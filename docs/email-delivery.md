# Email ownership and real inbox delivery

## How ownership is proven

Supabase Auth's **Confirm email** stays **OFF** in production and staging alike. It is locked off by ENGINE_LOCK,
because the TCG's `signUpOrSignIn` creates an account and signs in at once. With it off, Supabase marks every new
address as confirmed without checking the mailbox, so a Supabase account proves nothing about who owns the address.

Ownership comes from the **Worker's own verification email** (`apps/edge/src/routes/account.ts`), which the site
sends at sign-up and again from the account page.

| Property | How |
|---|---|
| Unguessable | 32 random bytes in the link. Only its SHA-256 is stored (`email_verification_tokens.token_hash`). |
| Bound | Each token belongs to one account and one address. It is refused if you're signed in to a different account (`wrong_account`), and the site names your signed-in address before anything is spent. |
| Short-lived and single-use | Expires after 24 hours, and spends on use. A spent or guessed token gets 410. |
| Rate-limited | One email a minute per account (429). |
| Follows the address | `isVerifiedFor` compares the verified address with the address in the session token. If the account's address changes, it is unverified again until the new address is confirmed. |

What depends on it:

- **Checkout:** `/api/billing/checkout` answers 403 `email_not_verified`.
- **Grants:** a grant waiting for an address (gift, complimentary) is claimed only when that address is verified.

Free reading and the TCG don't depend on it.

### Is it still secure with Confirm email off?

Yes, for what it protects (purchases and grants), with these limits:

1. **Squatting.** Anyone can register an address they don't own, but the account stays unverified. It can't buy, and
   it can't claim what is waiting for that address. When the owner signs up, the site says the address already
   exists. The owner then resets the password, through Supabase's recovery email, which only reaches the real mailbox.
   - The recovery sets a new password and revokes the squatter's sessions: their refresh token stops working and their
     password no longer signs in.
   - The squatter's **last access token stays valid until it expires**, because the Worker checks the token's
     signature and expiry, not the session. The lifetime is 3600 s on staging (`exp − iat`, ES256), so at most one
     hour, and only on an account that is still unverified.
   - Measured by `scripts/e2e/ownership.mjs`, section 4.
2. **Account-existence signal at sign-up.** "An account with that email already exists" tells a visitor an address
   is registered, as production does today. Login and password reset are neutral: the same message whether or not
   the account exists.
3. **The squatter's leftovers.** A display name or reading progress the squatter set stays on the account until the
   owner changes it.
4. **Email change.** With Confirm email off, a signed-in user can change the account's address through Supabase's
   API at once. The Worker then treats the account as unverified, and grants for the new address stay unclaimed
   until it is verified. Measured by `ownership.mjs`, section 5.

None of these needs a code change before launch. What they do need:

- **Real delivery of Supabase's recovery email** (below). Without it, an owner can't take back a squatted address.
- **JWT expiry of an hour or less** (Supabase → Project Settings → JWT).

## Real inbox delivery

Two systems send mail, and both need configuring. Neither costs money at launch volumes: Resend's free tier is
100 emails a day and 3,000 a month.

| Mail | Sent by | Today | For launch |
|---|---|---|---|
| Address verification | The Worker (`apps/edge/src/mailer.ts`) | `EMAIL_PROVIDER=log`: kept in the dev outbox, nothing leaves the machine | `resend`, from a verified domain |
| Password recovery | Supabase Auth | The built-in sender, which only delivers to the project team's addresses and is heavily rate-limited | Custom SMTP through Resend |

### 1. The sending domain (Resend, Cloudflare DNS)

1. Resend → Domains → add `euphoriauniverse.com`. Its records live on `send.euphoriauniverse.com` and
   `resend._domainkey`, so they don't touch the root MX and SPF records that Cloudflare Email Routing uses to
   receive admin@ and support@.
2. Cloudflare DNS: add Resend's records for it:
   - SPF (TXT);
   - DKIM (`resend._domainkey`, TXT);
   - the bounce MX.

   Wait for **Verified**.
3. DMARC: `_dmarc.euphoriauniverse.com TXT "v=DMARC1; p=none; rua=mailto:<monitoring address>"`. Move to
   `p=quarantine` after two clean weeks.
4. Create two Resend API keys with **sending access only**, restricted to that domain: one for the Worker, one for
   Supabase SMTP. They are never committed.

### 2. The production Worker (`euphoria-universe-site`)

- The vars are in the root `wrangler.jsonc`: `EMAIL_PROVIDER=resend`, `EMAIL_FROM="EUPHORIA <support@euphoriauniverse.com>"`
  (replies reach support@ through Email Routing) and `SUPPORT_EMAIL=support@euphoriauniverse.com`.
- Set the secret with `npx wrangler secret put RESEND_API_KEY`, as for the checklist's other Worker secrets.
- `PUBLIC_SITE_URL=https://euphoriauniverse.com`. The verification link is built from it.

### 3. Supabase Auth (production project)

- **Authentication → Emails → SMTP Settings:**
  - Enable custom SMTP.
  - Host `smtp.resend.com`, port 465, user `resend`; the password is the second Resend key.
  - Sender `support@euphoriauniverse.com`, name "EUPHORIA".
- **Authentication → Rate Limits:** custom SMTP starts at 30 emails an hour. That's enough for launch; raise it if
  recovery requests are refused.
- **Authentication → URL Configuration:**
  - Site URL: `https://euphoriauniverse.com`.
  - Redirect URLs include `https://euphoriauniverse.com/account/update-password`.
  - The site sends that page as `redirectTo`. A link with any other redirect falls back to the Site URL, and that
    fallback is tested in `ownership.mjs`.
- **Authentication → Emails → Templates → Reset password:** keep `{{ .ConfirmationURL }}`, and put the brand's wording
  around it.
- **Keep Confirm email OFF.**

### 4. Test with real inboxes before commercial launch

Use the owner's own test inboxes: one Gmail and one Outlook or iCloud. Don't write the addresses into the repo.

1. Sign up on the production site with inbox 1. The verification email arrives within a minute, **in the inbox**
   (not spam), from the brand domain.
2. Open the raw headers. `spf=pass`, `dkim=pass` and `dmarc=pass` must all be there.
3. Open the link signed in. It says "Your email is confirmed", and the account page shows Verified. Open it again: it
   says "expired or was already used". Open it while signed in to a different account: it refuses and names that
   account.
4. Ask for a second verification email at once: it is refused (wait a minute).
5. Password reset with inbox 1:
   - the email arrives from the custom SMTP sender;
   - the link opens `https://euphoriauniverse.com/account/update-password`;
   - the new password works and the old one doesn't;
   - the link doesn't work a second time.
6. Password reset for an address with no account: the same neutral message, and no email.
7. Repeat steps 1 and 5 with inbox 2.
8. Resend → Emails: every message shows **Delivered**. Check that no bounces or complaints are listed.
9. Record the date and results in `JANUARY_LAUNCH_CHECKLIST.md` (§9 and the consolidated checklist).

### On staging (optional)

Staging can exercise the same SMTP path, step 9 of `docs/staging.md`. Use a separate, sending-only Resend key and a
test sender. The browser suites don't need it: they read recovery links from the admin API and verification links
from the Worker's dev outbox.
