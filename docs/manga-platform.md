# Manga platform: architecture and local development

The EUPHORIA Premium platform adds paid weekly manga to the existing site
without changing how the rest of the site works. Production activation steps
are in [`JANUARY_LAUNCH_CHECKLIST.md`](../JANUARY_LAUNCH_CHECKLIST.md).

## Architecture

```
Browser (apps/site, React)                     Cloudflare (one Worker)
  /manga, /premium, /account, /admin ──────┐     static assets (unchanged, no Worker run)
  reader: /manga/read/:slug                │     /api/*, /media/*  → apps/edge (Worker)
        │  anon key + user session         │         │ service key (secret) → Supabase
        ▼                                  └────────▶│ Stripe (Checkout, Portal, webhooks)
  Supabase (RLS): catalogue, progress,                │ R2 bucket (private page images)
  bookmarks, settings, admin writes                   │ Resend (verification email)
```

- **Access control is server-side.** Postgres RLS hides unreleased chapters and
  all page rows from the public. The Worker's manifest decides page by page
  what each reader may see, using `has_premium_access()`. Images are served
  only through short-lived HMAC-signed URLs. There is no client-side paywall.
- **Admin** = a row in `app_admins` (granted only by SQL) **plus** a sign-in
  session unlocked in three steps: the password, the admin's own 7-digit PIN, and
  an 8-digit code emailed to `ADMIN_CODE_EMAIL` (admin@euphoriauniverse.com).
  Postgres decides (`is_admin()`, `20261205130000_admin_unlock.sql`); the Worker
  re-checks every admin route. The unlock is bound to that one session and ends
  after 8 hours, on Lock, or when the session signs out. Five wrong PINs lock the
  PIN for 15 minutes and email the admin mailbox; a code works once, for 10
  minutes, with 5 tries. A forgotten PIN is reset in the SQL editor:
  `delete from public.admin_pins where user_id = '<your user id>';` (the next
  visit to `/admin` sets a new one through an emailed setup code).
- **Payments**: Stripe Checkout (monthly or yearly; Managed Payments planned, §8 of the launch checklist)
  and Customer Portal. Every session carries `integration_identifier`. Webhooks are
  signature-verified, mode-isolated, idempotent (`stripe_events`), and always
  re-read the current object from Stripe. A nightly cron reconciles.
- **One account** across the site and the TCG beta (same Supabase project).
  Supabase email confirmation stays OFF; the Worker verifies email ownership
  itself, and checkout requires it.
- **Feature flag**: the site shows platform pages only when built with
  `VITE_MANGA_PLATFORM=1`. Without it the build is byte-for-byte today's site.
- **Releases are timestamps**: a chapter is visible when
  `status = 'published' and publish_at <= now()`. Scheduling needs no job.

| Path | What |
|---|---|
| `supabase/migrations/20261126170000_manga_platform.sql` | Schema, RLS, RPCs |
| `supabase/rollback/20261126170000_manga_platform_down.sql` | Manual last-resort rollback (never auto-applied) |
| `apps/edge/` | Worker: manifest, media, billing, webhooks, verification, uploads, analytics, cron |
| `apps/edge/wrangler.jsonc` | Local dev and staging config (no routes, cannot touch production) |
| `apps/site/src/platform/` | UI: accounts, reader, catalogue, Premium, legal drafts, roadmap, admin |
| `packages/core/test/manga-platform.*.test.ts` | Postgres RLS and rollback tests (PGlite) |
| `apps/edge/test/` | Worker tests |

## Local development ($0)

Everything below runs on your machine or on free tiers. Nothing touches
production. The full staging guide (free-tier limits, the local-Supabase
alternative, the browser test plan) is [`staging.md`](staging.md).

### 1. Free staging Supabase project (one-time)

1. Create a **new free organization** in Supabase (keeps it off any future Pro bill), then a project, e.g. `euphoria-staging`.
2. SQL editor: create stand-ins for the beta's tables only if you need them, then paste and run `supabase/migrations/20261126170000_manga_platform.sql`.
   Do **not** run `supabase link`/`db push` from this repo for staging: the CLI's linked project is easy to confuse with production.
3. Authentication → URL configuration: site URL `http://localhost:5173`, add redirect `http://localhost:5173/account/update-password`. Then run `supabase/migrations/20261205130000_admin_unlock.sql` too (after the platform and blog migrations).
4. Make yourself admin after signing up locally:
   `insert into public.app_admins (user_id) values ('<your staging user id>');`
   Then open `/admin`: the first visit emails a setup code (in development it lands
   in the Worker's dev outbox, `GET /api/dev/outbox`) and you choose the PIN. After
   that, every session asks for the PIN, then an emailed code.

### 2. Stripe sandbox (one-time)

The **Euphoria Universe sandbox** (`acct_1Ugfjq2212bxuTMO`, test mode only) was set up on 2026-11-28 with the
Stripe CLI (`npm install -g @stripe/cli`, then `stripe login`):

| Object | Sandbox id |
|---|---|
| Product "EUPHORIA Premium" (tax code `txcd_10303002`, provisional) | `prod_ViDAJu7uGdTBwq` |
| Monthly, $4.99 before tax (`tax_behavior` exclusive), lookup key `euphoria_premium_monthly` → `STRIPE_PRICE_ID` | `price_1Ugmjx2212bxuTMObD7HuFnJ` |
| Annual, $49.99 before tax (exclusive), lookup key `euphoria_premium_yearly` → `STRIPE_PRICE_ID_YEARLY` | `price_1Ugmjy2212bxuTMOZPtCDZJU` |
| Customer portal configuration (the default) | `bpc_1Ugmkm2212bxuTMOWfWxDjh9` |

The product's **tax code** is Stripe data, not code: change it in the Dashboard (Product catalogue → EUPHORIA
Premium → Tax code) or with `stripe products update <prod> -d tax_code=…`, and Checkout uses the new code from the
next session. `txcd_10303002` is provisional: confirming it is a launch requirement (launch checklist §7.1).

1. **Restricted test key.** Create it yourself and paste it into the file yourself. Never paste it into a chat, an
   issue or a commit.
   1. Open the sandbox Dashboard, then Developers → API keys → **Create restricted key**, and choose "Building your
      own integration". Name it `euphoria-edge-dev`.
   2. Set these permissions and leave **every other resource at None**:

      | Resource | Permission | Used for |
      |---|---|---|
      | Customers | **Write** | one Stripe customer per reader, created before checkout |
      | Checkout Sessions | **Write** | starting checkout |
      | Customer portal | **Write** | the Manage billing link |
      | Subscriptions | **Read** | webhook re-reads, Refresh status, nightly reconciliation |
      | Invoices | **Read** | invoice events |
      | Charges | **Read** | refund and dispute events |
      | Products **and** Prices | **Read** (never Write) | the catalogue check: Admin → Settings → Stripe prices, and the nightly job |

      **Must stay at None** (the check script probes each one): Refunds, Payment Methods, Disputes, Balance, Payouts,
      Webhook Endpoints, and every catalogue write (Products and Prices Write).
      - Refunds are issued by a person in the Stripe Dashboard and reach the site through the `refund.created`,
        `refund.updated`, `refund.failed` and `charge.refund.updated` webhooks. The Worker reads the refund's charge
        to find the reader, which is why Charges **Read** is needed: without it those webhooks answer 500 and Stripe
        keeps retrying them (staging, 2026-11-29). The Worker never needs to create a refund, so a leaked key must
        not be able to.
      - Payment methods are chosen and stored by Stripe (Managed Payments, dynamic payment methods). The Worker never
        reads them.

      **Why Products/Prices Read is kept.** Nothing in checkout needs it: Checkout validates the price id itself and
      subscription items embed their price. It earns its place as a guard: the catalogue check reads both prices and
      the product and flags an archived price, the wrong interval or currency, an unspecified tax behaviour, a missing
      tax code, and above all a site label that doesn't match what Stripe charges (`premium_price_label` says
      "$4.99" but the price is $5.99). It is read-only and exposes nothing a reader can't see on the Checkout page. The
      Worker never creates, changes or deletes products or prices; those are made once with the CLI (below) or in the
      Dashboard, by a person.
   3. Create the key, copy it once, and paste it into `apps/edge/.dev.vars` as `STRIPE_SECRET_KEY=rk_test_…`, with
      the two price ids above. `.dev.vars` is git-ignored (`.gitignore` line 30) and has never been committed.
   4. Check it: `node scripts/stripe-check-key.mjs`.
      - It refuses live and full-access keys.
      - It confirms each call the Worker makes.
      - It verifies both prices: US$4.99 / month and US$49.99 / year, `tax_behavior` exclusive, active, one product,
        with a tax code. Annual is read from `STRIPE_PRICE_ID_YEARLY`, or found by its lookup key.
      - It confirms that catalogue writes, refunds, subscription/charge/dispute changes, payment methods, the balance,
        payouts and webhook endpoints are refused. Each write probe is built so it can't succeed (an empty body or an
        id that doesn't exist), so nothing changes even when a permission is wrongly granted.
      - It prints only HTTP status codes, never the key.
      - It creates and deletes a throwaway customer, and expires the one Checkout Session it opens.
   5. For production in January, create the same key in live mode (`rk_live_…`). It goes only into
      `wrangler secret put STRIPE_SECRET_KEY` (launch checklist §4), never into a file.
2. Run `stripe listen --events <the list in JANUARY_LAUNCH_CHECKLIST.md §, Webhook endpoint> --forward-to
   http://127.0.0.1:8787/api/stripe/webhook` (comma-separated; CLI 1.55 requires `--events`). It prints the `whsec_…`
   for `STRIPE_WEBHOOK_SECRET`. It runs on the CLI's own sandbox login, not the restricted key, which can't open a
   listener session.
3. Pay with test card `4242 4242 4242 4242` (any CVC, any future date). Link's test passcode is `000000`.

To rebuild the catalogue, or to create the live one in January, run these with `--live` added (Git Bash on
Windows needs `export MSYS_NO_PATHCONV=1` so URLs pass through untouched):

```bash
stripe products create -d name="EUPHORIA Premium" -d tax_code=txcd_10303002 \
  -d description="Weekly EUPHORIA manga: every chapter in full in the web reader, including subscriber-exclusive releases."
stripe prices create -d product=<prod> -d unit_amount=499  -d currency=usd -d "recurring[interval]=month" \
  -d lookup_key=euphoria_premium_monthly -d nickname=Monthly -d tax_behavior=exclusive
stripe prices create -d product=<prod> -d unit_amount=4999 -d currency=usd -d "recurring[interval]=year" \
  -d lookup_key=euphoria_premium_yearly -d nickname=Annual -d tax_behavior=exclusive
stripe billing_portal configurations create \
  -d "business_profile[headline]=Manage your EUPHORIA Premium subscription" \
  -d "business_profile[privacy_policy_url]=https://euphoriauniverse.com/privacy" \
  -d "business_profile[terms_of_service_url]=https://euphoriauniverse.com/terms" \
  -d "default_return_url=https://euphoriauniverse.com/account" \
  -d "features[invoice_history][enabled]=true" -d "features[payment_method_update][enabled]=true" \
  -d "features[subscription_cancel][enabled]=true" -d "features[subscription_cancel][mode]=at_period_end" \
  -d "features[subscription_cancel][proration_behavior]=none" \
  -d "features[subscription_cancel][cancellation_reason][enabled]=true" \
  -d "features[subscription_cancel][cancellation_reason][options][]=too_expensive" \
  -d "features[subscription_cancel][cancellation_reason][options][]=unused" \
  -d "features[subscription_cancel][cancellation_reason][options][]=missing_features" \
  -d "features[subscription_cancel][cancellation_reason][options][]=other" \
  -d "features[subscription_update][enabled]=true" -d "features[subscription_update][default_allowed_updates][]=price" \
  -d "features[subscription_update][proration_behavior]=always_invoice" \
  -d "features[subscription_update][products][0][product]=<prod>" \
  -d "features[subscription_update][products][0][prices][]=<monthly price>" \
  -d "features[subscription_update][products][0][prices][]=<yearly price>" \
  -d "features[subscription_update][schedule_at_period_end][conditions][0][type]=shortening_interval"
```

The first portal configuration on an account becomes its default, which is what the Worker's portal
sessions use. If one already exists, update the default instead of creating another.

### 3. Configure and run

```bash
cp apps/edge/.dev.vars.example apps/edge/.dev.vars   # then fill in staging + rk_test_ values
# apps/site/.env.local (git-ignored):
#   VITE_SUPABASE_URL=<staging url>
#   VITE_SUPABASE_ANON_KEY=<staging anon key>
#   VITE_MANGA_PLATFORM=1
#   VITE_SUPPORT_EMAIL=<temporary support address>

npm run edge:dev      # Worker on http://127.0.0.1:8787 (R2 + cron simulated locally)
npm run site:dev      # site on http://localhost:5173, proxies /api and /media to the Worker
```

- **Email** is captured, not sent: watch the `edge:dev` terminal or open
  `http://localhost:5173/api/dev/outbox` for verification links. This works only
  with `ENVIRONMENT=development` (the `wrangler.jsonc` default for `edge:dev`).
  Staging and production refuse the log mailer and the outbox, and need Resend.
- **Verify while signed in**: a verification link only works for the account
  that asked for it. Signed out, the page asks you to sign in first.
- **Cron**: `curl "http://127.0.0.1:8787/__scheduled?cron=17+7+*+*+*"`.
- **Health**: `http://localhost:5173/api/health` shows what is configured (never secrets).
- Turn premium on in Admin → Settings (`premium_enabled`) to test checkout with card `4242 4242 4242 4242`.

### Tests

```bash
npm run edge:test     # Worker + Postgres RLS suites
npm test              # everything
npm run typecheck
```

Known on Windows only: `npm run build:hosted` fails before building
(Node 24 refuses to spawn `npm.cmd` without a shell), and three
`scripts/verify-workflow` tests fail on CRLF line endings. Both pass on CI
(Linux). Build locally with `npm run site:build` and
`VITE_BASE=/beta/ WEB_OUT_DIR=apps/site/dist/beta npm run web:build`.
