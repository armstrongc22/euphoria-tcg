# EUPHORIA Premium — January Launch Checklist

> **Nothing in this file happens automatically.** Every paid upgrade, production
> change and live-payment step below waits for explicit owner approval. Until
> then the infrastructure budget is **$0**, and `feat/manga-platform` must **not**
> be merged into `master`: a push to `master` deploys the site to production
> **and** applies database migrations to the production Supabase project.

Development lives on `feat/manga-platform`. Local development and staging use
only free tooling (see `docs/manga-platform.md`). This checklist turns that work
into a production launch with configuration and deployment, not new code.

Contents: §1 Paid upgrades · §2 Monthly cost estimate · §3 External accounts ·
§4 Environment variables and secrets · §5 Production R2 bucket · §6 Supabase
production migration · §7 Stripe live configuration · §8 Managed Payments
eligibility · §9 Transactional email domain · §10 Branded addresses ·
§11 Production deployment procedure · §12 Final security and regression tests ·
§13 Rollback procedures · §14 Premium outside Stripe · §15 Launch readiness (2026-11-29) ·
§16 **Everything that needs you** (one checklist) · §17 **January deployment checklist** (consolidated, in order)

Related docs: [`docs/staging.md`](docs/staging.md) (free staging and browser tests),
[`docs/payment-methods.md`](docs/payment-methods.md), [`docs/premium-country-coverage.md`](docs/premium-country-coverage.md),
[`docs/substack-migration.md`](docs/substack-migration.md).

---

## 1. Paid upgrades required (approve each one)

| # | Upgrade | Why it is needed | Approved |
|---|---|---|---|
| 1 | **Supabase Pro** on the production organization | Daily backups, no free-tier pausing, higher Auth/DB limits, before money depends on the database | ☐ |
| 2 | **Cloudflare Workers Paid** | Each manga page image is a Worker request. The free plan's 100,000 requests/day is roughly 5,000 chapter reads/day. Paid includes 10M/month. Static pages stay free either way. | ☐ |
| 3 | **Enable R2** on the Cloudflare account (metered; free tier below) | Private storage for chapter pages and covers. Enabling it means buying an "R2 subscription" through Cloudflare's checkout even at $0 usage; expect to add a card. Local testing doesn't need it (Miniflare). | ☐ |
| 4 | **Stripe live mode** (no monthly fee; per-transaction fees) | Taking real payments | ☐ |
| 5 | **Resend** (free tier at first) | Verification and transactional email from the brand domain | ☐ |

Not needed: business email mailboxes (§10 uses free forwarding), any
Fourthwall change, any new framework or host. **Merchandise stays on
Fourthwall**: nothing here sells or fulfils merchandise.

## 2. Estimated monthly expenses

Fixed costs (verify current prices before purchase; sources at the end of this section):

| Item | Estimate | Notes |
|---|---|---|
| Supabase Pro | **$25.00** | Includes $10/month compute credit, which covers one Micro project (production). **Keep the staging project in a separate free organization**: every extra project in a Pro org adds ≥ $10/month. |
| Cloudflare Workers Paid | **$5.00** | |
| Cloudflare R2 | **$0.00** at launch scale | Free each month: 10 GB-month storage, 1M Class A (writes), 10M Class B (reads); egress is free. A 20-page chapter at ~400 KB/page ≈ 8 MB, so 100 chapters ≈ 0.8 GB. Above the free tier: $0.015/GB-month, $4.50/M writes, $0.36/M reads. |
| Resend | **$0.00** | Free tier: 100 emails/day (Resend's blog states 3,000/month). Upgrade when signups outgrow it. |
| Email receiving (Cloudflare Email Routing) | **$0.00** | Forwarding only; see §10. |
| **Fixed total** | **≈ $30 / month** | Costs at 1k, 10k and 100k subscribers: §15.5 |

Variable costs per **$4.99** subscription payment (approximate; confirm on Stripe's pricing page):

| Fee | ≈ per payment |
|---|---|
| Card processing (US standard 2.9% + 30¢) | $0.44 |
| Stripe Billing (0.7% of recurring volume) | $0.03 |
| Managed Payments (3.5% of the full amount incl. indirect tax, *on top of* processing; only if enabled, §8) | $0.17+ |
| **Approx. net to EUPHORIA** | **≈ $4.35** (≈ $4.52 without Managed Payments, but then tax registration and filing are yours) |

Sources: [Stripe Managed Payments pricing](https://support.stripe.com/questions/managed-payments-pricing),
[Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/),
[Supabase pricing](https://supabase.com/pricing) /
[compute credits](https://supabase.com/docs/guides/platform/manage-your-usage/compute),
[Resend pricing](https://resend.com/pricing).

## 3. External accounts and services

| Service | Action | Owner login |
|---|---|---|
| Supabase | Upgrade the production org (§1). Keep the free **staging** project in its own free org. | existing |
| Cloudflare | Upgrade Workers; enable R2; create the bucket (§5); optional Email Routing (§10) | existing |
| Stripe | Activate the account for live payments (business details, bank account, identity verification); request Managed Payments review (§8) | new or existing |
| Resend | Create the account; verify the sending domain (§9) | new |
| GitHub | Add repository variables and secrets (§4) | existing |
| Google Analytics | Nothing new; existing GA4 property receives the new events | existing |
| Amazon / Kickstarter | Set the real URLs in Admin → Settings when available | existing |

Content and legal checks before selling:
- [ ] **Amazon KDP Select**: if any volume is enrolled, its exclusivity bars offering that same content digitally elsewhere, including behind this paywall. Check every volume before publishing it as Premium.
- [ ] **Legal pages**: `/terms`, `/privacy` and `/subscription-terms` are drafts marked "pending legal review". Have them reviewed, fill in the bracketed placeholders (refund policy, merchant of record), and remove the draft banner.
- [ ] **Support address**: set `support_email` (Admin → Settings) and `VITE_SUPPORT_EMAIL` to the launch address.

## 4. Environment variables and secrets

Nothing secret is ever committed. Production secrets live only in Cloudflare
Worker secrets and GitHub Actions secrets.

### Worker: plain vars (in the root `wrangler.jsonc`, §11)

| Var | Production value |
|---|---|
| `ENVIRONMENT` | `production`. The Worker fails closed: a missing or misspelt value is also treated as production (live payments only, no dev outbox). Staging must say `staging`. |
| `PUBLIC_SITE_URL` | `https://euphoriauniverse.com` |
| `SUPABASE_URL` | production project URL (public) |
| `SUPABASE_PROJECT_REF` | the production project's ref (the URL's subdomain). The Worker refuses a `SUPABASE_URL` that is not this project, so production can't be pointed at staging by mistake. |
| `PRODUCTION_SUPABASE_PROJECT_REF` | the same ref. Development and staging use it to prove they are **not** production (`apps/edge/src/target.ts`). |
| `SUPABASE_ANON_KEY` | production anon key (public; already shipped in the site bundle) |
| `STRIPE_MODE` | `live` (the Worker rejects a test key in live mode and vice versa) |
| `STRIPE_PRICE_ID` | live `price_…` for EUPHORIA Premium monthly |
| `STRIPE_PRICE_ID_YEARLY` | live `price_…` for EUPHORIA Premium Annual (leave unset to sell monthly only) |
| `STRIPE_TAX_MODE` | `managed_payments` (§8). It must be set explicitly: a live Worker with no value treats Stripe as unconfigured and sells nothing. `stripe_tax` **only with your written approval**. `none` is never for production. |
| `STRIPE_PROMOTION_CODES` | `off` until a promotion is planned. `on` shows Checkout's promotion-code field (§14). |
| `PAST_DUE_GRACE_DAYS` | `7` |
| `MEDIA_URL_TTL_SECONDS` | `900` |
| `EMAIL_PROVIDER` | `resend`. The log mailer is refused outside development: email is then "not configured" and verification can't be sent. |
| `EMAIL_FROM` | `EUPHORIA <noreply@euphoriauniverse.com>` |
| `EMAIL_REPLY_TO` | `support@euphoriauniverse.com` |
| `SUPPORT_EMAIL` | `support@euphoriauniverse.com` |

### Worker secrets (`npx wrangler secret put <NAME>`; the production Worker is `euphoria-universe-site`)

| Secret | Source |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project settings → API (server only) |
| `SUPABASE_JWT_SECRET` | Supabase → JWT settings. Needed only while the project signs with legacy HS256. **Do not migrate the production project's signing keys** for this launch; that is a protected auth change under ENGINE_LOCK. |
| `STRIPE_SECRET_KEY` | live **restricted** key `rk_live_…` (§7) |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` of the live endpoint (§7) |
| `MEDIA_SIGNING_KEY` | new random value: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` (43 characters). Outside development the Worker refuses keys shorter than 32 characters. Never reuse the development value. |
| `RESEND_API_KEY` | Resend → API keys (sending access, production domain only) |

### Site build (GitHub → Settings → Secrets and variables → Actions → Variables)

| Variable | Value | Effect |
|---|---|---|
| `VITE_MANGA_PLATFORM` | `1` | Turns on the platform UI. **Unset = today's site exactly.** |
| `VITE_SUPPORT_EMAIL` | launch support address | Fallback contact on account and legal pages |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | (already set) | unchanged |

`.github/workflows/deploy-cloudflare.yml` already passes both new variables to
the build; while they are unset, the build is unchanged.

## 5. Production R2 bucket

- [ ] Cloudflare → R2 → Create bucket **`euphoria-manga-prod`**, Standard storage class, automatic location (or a location hint near most readers).
- [ ] **Public access: OFF.** Do not enable the `r2.dev` URL or attach a custom domain. All access goes through the Worker, which checks entitlement and signatures.
- [ ] CORS: none needed (same-origin through the Worker).
- [ ] Lifecycle rule: abort incomplete multipart uploads after 7 days. No expiry rules on objects.
- [ ] No API tokens needed: the Worker uses the `MEDIA` binding.
- [ ] Staging later uses a separate bucket, `euphoria-manga-staging`. Never point staging at the production bucket.

## 6. Supabase production migration procedure

The migration `supabase/migrations/20261126170000_manga_platform.sql` is
additive and idempotent. It creates new tables and functions only, never alters
`profiles`, `match_history`, `owned_cards`, `reward_events`, `active_decks`,
`feedback_reports` or `interest_signups`, and seeds settings with
`premium_enabled = false`.

1. [ ] Rehearse on the staging project first: apply it, run the staging E2E list (§12), and confirm the beta still signs in against staging. Staging's TCG schema is proved identical to production's (`docs/production-schema.md`).
2. [ ] Back up production the same day, before the merge (`docs/backup-recovery.md`). After the Pro upgrade, confirm a fresh daily backup exists, and **also** take the manual `pg_dump` 17 backup (custom format, `public`, `auth` and `supabase_migrations`, plus a schema-only SQL file). Verify it (table of contents, full read, SHA-256), then encrypt it and store it off-repo. It holds every player's email and password hash. The Realtime entries for PvP are not in a schema-filtered dump: after any restore, re-add them.
3. [ ] Record baselines, read-only: `supabase/verify/row_counts.sql` (one count per table, accounts included). Save the CSV, plus the project settings record (`docs/backup-recovery.md`).
3a. [ ] Run `supabase/verify/manga_preflight.sql` (read-only) in the production SQL editor and save the output.
    Go ahead only with **no `STOP` rows** and step 7 "not applied yet". A `STOP` row is a hand-made object with a
    manga name, which the migration would silently keep or replace. See `docs/unified-accounts.md`. (First run,
    2026-11-29: passed.)
3b. [ ] Run `supabase/verify/schema_capture.sql` (read-only) and save the CSV next to the preflight's. It records the
    exact structure as it was before the migration (`docs/production-schema.md`). Compare it with the repo's
    record: `node scripts/staging/capture.mjs compare supabase/staging/production-structure.json <capture.csv>`.
4. [ ] Apply. The normal path is the merge to `master` (§11), where `.github/workflows/supabase-migrations.yml` runs `supabase db push`. The manual alternative is `supabase db push --linked` with the CLI linked to production.
5. [ ] Verify: the 21 new tables exist with RLS enabled; `row_counts.sql` shows the TCG, site and auth counts unchanged; a beta login and reward claim still work; a Founder List signup still inserts. Run the preflight again: its "TCG fingerprint" rows must equal the saved output, and step 7 must say "already applied". Run `supabase/verify/access_probe.sql` (read-only): no `EXPOSED` rows, now with the manga tables included.
5a. [ ] One account: sign in at `/beta/`, then open `/manga`. You should already be signed in, with no new sign-up.
6. [ ] Auth settings (Supabase → Authentication). **Keep "Confirm email" OFF** (ENGINE_LOCK). Add `https://euphoriauniverse.com/account/update-password` to Redirect URLs. Configure custom SMTP with Resend (§9) so password-reset emails reach real users; Supabase's built-in sender only delivers to project team addresses.
7. [ ] Grant the first admin in the SQL editor: `insert into public.app_admins (user_id, note) values ('<your auth user id>', 'owner');`. Admin requires a session unlocked by the admin's 7-digit PIN and a code emailed to admin@euphoriauniverse.com, in every environment (`20261205130000_admin_unlock.sql`; it can't be switched off): the first visit to `/admin` emails a setup code and asks you to choose the PIN.
8. [ ] In the repo, append `"20261126170000"` to `APPLIED_TO_PRODUCTION` in `packages/core/test/migration-order.test.ts`.

## 7. Stripe live configuration

The sandbox has all of this already (docs/manga-platform.md §2 lists the ids and the CLI commands; rerun them with `--live`).

1. [ ] **Product**: "EUPHORIA Premium", with two prices on the same product. Both give exactly the same Premium access.
   Amounts confirmed by the owner on 2026-11-28:
   - **Monthly, $4.99 USD**, lookup key `euphoria_premium_monthly`, nickname `Monthly`.
   - **Annual, $49.99 USD**, lookup key `euphoria_premium_yearly`, nickname `Annual`.
     - Advertised as "About two months free" (Admin → Settings → `premium_yearly_savings_label`).
     - The arithmetic: 12 × $4.99 = $59.88, so the annual plan saves $9.89, about 1.98 months.
   - **Tax behaviour: exclusive** (decided 2026-11-28). $4.99 and $49.99 are base prices before tax, and Checkout
     adds tax where it applies. Create both live prices with `tax_behavior=exclusive`, as the sandbox prices are.
   - **Product tax code (LAUNCH REQUIREMENT): confirm the final classification with your accountant before taking
     live payments.**
     - Provisional: `txcd_10303002` Digital Magazines/Periodicals, viewable only, subscription. The sandbox uses it.
     - Alternative: `txcd_10302003` Digital Books, viewable only, subscription.
     - Both are eligible for Managed Payments. ([Stripe tax codes](https://docs.stripe.com/tax/tax-codes))
     - The code is set on the product in the Dashboard and needs no code change.
   - **Price display (legal review)**. The Premium page shows US-dollar prices "before any tax", and Checkout
     shows the final price, with tax, in the reader's currency before they pay.
     - The EU, the UK, Australia and some other places generally expect consumer prices to be shown with tax
       included.
     - Ask the legal review whether the checkout display is enough for where you sell. If it isn't, the options are
       tax-inclusive prices (`tax_behavior=inclusive`, so EUPHORIA absorbs the tax) or per-region price labels
       (not built). Both need your decision.
2. [ ] **Customer portal**:
   - cancellations **at period end**, with a cancellation reason;
   - payment-method updates and invoice history;
   - switching between the monthly and yearly prices of EUPHORIA Premium only. Moving to yearly applies at once and invoices the difference (`always_invoice`); moving to monthly waits for the end of the paid year (`schedule_at_period_end` on a shortening interval);
   - no quantity changes;
   - links to `/terms` and `/privacy`.
3. [ ] **Webhook endpoint** `https://euphoriauniverse.com/api/stripe/webhook`. API version **2026-11-18.endive** (matches stripe-node 23.2.0), snapshot payloads. Events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`,
   `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `invoice.finalized`, `invoice.voided`, `invoice.marked_uncollectible`,
   `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`,
   `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`.
   Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
4. [ ] **Restricted key** `rk_live_…` with only these permissions, and everything else **None**:
   - Customers **Write**, Checkout Sessions **Write** and Customer portal **Write**;
   - Subscriptions **Read**, Invoices **Read** and Charges **Read**;
   - Products **Read** and Prices **Read** (never Write): the Worker's catalogue check compares the real prices with
     the advertised labels (Admin → Settings → Stripe prices, and the nightly cron).
   - **Must be None**: Refunds, Payment Methods, Disputes, Balance, Payouts, Webhook Endpoints, and any write on
     Products or Prices. The sandbox key currently grants **Refunds** and **Payment Methods**: set both to None
     (§16).

   The product, prices and portal configuration are made once with the Stripe CLI, never by the Worker.
   - Create the sandbox twin first and check it with `node scripts/stripe-check-key.mjs`. Step-by-step
     instructions are in docs/manga-platform.md §2. The script refuses live keys and never prints the key.
   - The live key goes only into `wrangler secret put STRIPE_SECRET_KEY`. It is checked by `/api/health` and the
     Phase B live smoke test.
5. [ ] **Revenue recovery**: Smart Retries on; retry window ≤ 7 days to match `PAST_DUE_GRACE_DAYS`; after all retries fail, **cancel the subscription**. Send emails for failed payments and expiring cards.
6. [ ] Statement descriptor `EUPHORIA`; email receipts on; Radar default rules.
7. [ ] Keep test and live strictly separate: the staging/dev Worker uses only `sk_test_…`/`rk_test_…`. The Worker ignores webhook events whose `livemode` differs from its own, and entitlement checks are scoped by livemode.

## 8. Managed Payments (preferred; Stripe as merchant of record, subject to approval)

Managed Payments is the planned architecture, and **it depends on Stripe's approval**.
- Development, staging and the production block in §11 all set `STRIPE_TAX_MODE=managed_payments`.
- **Nothing falls back automatically.** If Stripe refuses a Managed Payments session (for example because the
  account isn't approved), the reader sees "Checkout is unavailable right now. You haven't been charged". The
  Worker logs the reason, and no other tax mode is tried (unit-tested).
- Moving to Stripe Tax is a one-line config change that **needs your approval** (end of this section).

### 8.1 Request approval now (there's no need to wait for January)

Requesting review costs nothing, takes no payments and changes nothing on the site. The Worker stays in test mode
until §11.

1. [ ] Sign in to the Stripe Dashboard in **live** mode: your real account, not the "Euphoria Universe sandbox".
2. [ ] If the account isn't activated, Stripe first asks for business details. The form is usually "Activate
   payments", or Settings → Business:
   - legal entity and a US address (the US is a supported business location);
   - the website `https://euphoriauniverse.com` and a product description;
   - the statement descriptor `EUPHORIA`, a payout bank account and identity verification.

   Activation is **your decision**. It's free, and no money moves until a live key is used.
3. [ ] Open **Settings → Managed Payments** (`https://dashboard.stripe.com/settings/managed-payments`) and request
   or activate it. Stripe reviews business type, geography and product.
4. [ ] Describe the product consistently with the tax code, for example: "A subscription to EUPHORIA, an original
   manga published in weekly chapters and read in the web browser only (no downloads). Access is fully automated,
   and we hold all rights. US$4.99 a month or US$49.99 a year."
5. [ ] Reviewers may look at the site, but the Premium page and checkout are hidden in production until launch
   (`VITE_MANGA_PLATFORM` is unset).
   - Offer screenshots of the local build and the draft Subscription Terms instead.
   - A hosted staging copy needs R2 enabled (metered, §1.3). Ask for it to be set up only if you approve that.
6. [ ] Answer Stripe's follow-up questions in the Dashboard. Note the outcome and date here: ____________.
   You activated it on 2026-11-29. **Live activation stays an open external dependency** until the Dashboard or
   Stripe Support confirms it (`docs/payment-methods.md`, "Live activation"; `docs/security-roadmap.md`, SR-9). No
   live Checkout Session and no real transaction is created to check it. The sandbox result doesn't carry over: it
   is a separate account.
7. [ ] Once approved: create the live product and prices with the confirmed tax code (§7.1). No code changes.

I haven't been able to see the live Dashboard, so screen names may differ slightly. Stripe's setup guide links the
settings page above.

### 8.2 Eligibility (from Stripe's docs)

Sources: [eligibility](https://docs.stripe.com/payments/managed-payments/eligibility),
[overview](https://docs.stripe.com/payments/managed-payments),
[tax compliance](https://docs.stripe.com/payments/managed-payments/tax-compliance).

- [ ] **Direct integration only**: no Connect platforms, Express accounts or platform-controlled accounts.
  EUPHORIA's integration is direct.
- [ ] **Digital products only**, each with an **eligible product tax code**. The product must be fully automated
  and sold directly, and you must hold the rights to it. Ineligible codes fail at checkout.
- [ ] **Stripe Checkout only.** The Worker already omits the parameters Managed Payments forbids
  (`automatic_tax`, `customer_update`, `tax_id_collection`, `payment_method_types`, `invoice_creation`,
  `adaptive_pricing`). This is unit-tested.
- [ ] **Fee: 3.5%** of each successful transaction including indirect tax, on top of processing. Stripe handles
  indirect tax where covered, and submits disputes. The dispute fee itself remains EUPHORIA's.
- **Who can buy**: customers anywhere except Stripe's restricted list (Ascension Island, China, Cuba, Iran, Kosovo,
  North Korea, Russia, Syria and Tristan da Cunha). Of the 100 most populous countries, 94
  can buy. Stripe enforces this: in the sandbox, Chinese and Russian buyers were refused at payment.
- **Local currencies and payment methods**: Adaptive Pricing is always on, so readers in supported markets see and
  pay a converted price. The base prices stay in USD.
  - Stripe chooses the payment methods; their configurations are Stripe-owned under Managed Payments.
  - Sandbox probes showed local prices in 17 countries and USD in Nigeria, Egypt, Argentina and Ethiopia, as
    Stripe's list predicts.
  - [ ] UPI (India) and Pix (Brazil) are on in the Managed Payments configurations, but the sandbox didn't offer
    them to simulated buyers. Check in live mode after approval.
- [ ] **Link is the seller of record** where Stripe covers the tax. Checkout and receipts say "Sold through Link",
  and Link sends receipts and renewal emails and supports readers.
  - The Premium FAQ says "Your receipt names the seller of record".
  - The Subscription Terms draft keeps a `[confirm at launch]` marker for the final wording.
- Stripe can refund within 60 days, and may ask you product questions. If you don't answer within 48 hours, it may
  refund without your approval.
- Verified in the sandbox on 2026-11-28, all with `managed_payments[enabled]=true`:
  - Stripe accepted subscription Checkout Sessions with a Customer created beforehand, our metadata,
    `trial_end` (deferred billing, §14) and `allow_promotion_codes`.
  - A US test card paid; a declined card and restricted countries were refused.

### 8.3 Where Managed Payments does NOT take on indirect tax

Full table: [`docs/premium-country-coverage.md`](docs/premium-country-coverage.md).

Of the 94 countries in the top 100 that can buy, Stripe covers 46.
In the other **48**, sales still go through Managed Payments (payments, fraud, disputes and support),
but **registering, collecting, filing and remitting the tax are EUPHORIA's**:

Pakistan (PK), Brazil (BR), Bangladesh (BD), Democratic Republic of the Congo (CD), Ethiopia (ET), Tanzania (TZ), Colombia (CO), Sudan (SD), Myanmar (MM), Algeria (DZ), Argentina (AR), Iraq (IQ), Afghanistan (AF), Uzbekistan (UZ), Angola (AO), Morocco (MA), Mozambique (MZ), Peru (PE), Ivory Coast (CI), Yemen (YE), Madagascar (MG), Venezuela (VE), Niger (NE), Burkina Faso (BF), Mali (ML), Sri Lanka (LK), Malawi (MW), Somalia (SO), Chile (CL), Chad (TD), Senegal (SN), Guatemala (GT), Ecuador (EC), Cambodia (KH), Guinea (GN), South Sudan (SS), Rwanda (RW), Benin (BJ), Burundi (BI), United Arab Emirates (AE), Tunisia (TN), Jordan (JO), Haiti (HT), Bolivia (BO), Dominican Republic (DO), Honduras (HN), Papua New Guinea (PG), Sierra Leone (SL).

Stripe Tax can calculate and collect in these countries once you record a registration. There's no extra Stripe Tax
calculation fee on Managed Payments transactions.
- [ ] **Decide with your accountant** whether to sell there and register, sell while below thresholds, or not sell
  there yet. **Not selling there is now the default** (`premium_countries` = Stripe-taxed countries, Admin →
  Settings → "Where Premium is sold"). Free chapters stay open everywhere. Widening the list is your decision.

### 8.4 If Managed Payments is not approved (alternative, approval required)

- `STRIPE_TAX_MODE=stripe_tax` makes Stripe calculate and collect, but registrations and filings are yours. **Use it
  only with your written approval, after consulting an accountant.** It's one Worker var and needs no code change.
- Selling digital subscriptions abroad can create VAT/GST registration duties in many countries.
  - Use Stripe Tax's threshold monitoring and your accountant to decide where to register.
  - Record each registration in Stripe (Tax → Locations). Stripe collects nothing where no registration is
    recorded.
- Without Managed Payments, fraud and disputes are yours. Also subscribe to `radar.early_fraud_warning.created`
  and decide how to act on it (Stripe recommends handling it). The Worker doesn't handle it yet.
- `none` (no tax at all) is never acceptable in production.

## 9. Transactional email domain verification

Never send transactional mail from a Gmail address.

1. [ ] Resend → Domains → add `euphoriauniverse.com` (or a sending subdomain such as `mail.euphoriauniverse.com`).
2. [ ] Add Resend's DNS records in Cloudflare DNS: SPF (TXT), DKIM (`resend._domainkey` TXT), bounce MX on the sending subdomain. Wait for **Verified**.
3. [ ] DMARC: `_dmarc.euphoriauniverse.com TXT "v=DMARC1; p=none; rua=mailto:<monitoring address>"`. Tighten to `quarantine` after two clean weeks.
4. [ ] Worker: `EMAIL_PROVIDER=resend`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, secret `RESEND_API_KEY`.
5. [ ] Supabase Auth → SMTP: host `smtp.resend.com`, port 465, user `resend`, password = a Resend API key, sender `noreply@euphoriauniverse.com`, name "EUPHORIA".
6. [ ] Send a verification email and a password reset to Gmail and Outlook test inboxes; check SPF/DKIM/DMARC pass in the headers.

## 10. Branded email addresses

All addresses are configuration (Worker vars, `site_settings.support_email`,
`VITE_SUPPORT_EMAIL`); none are hardcoded. The temporary Gmail contact stays in
use until this section is done.

| Address | Purpose | Receiving | Sending |
|---|---|---|---|
| `support@euphoriauniverse.com` | Reader support, reply-to | Cloudflare Email Routing → current inbox (free) | Reply from the inbox ("send as", optional) |
| `noreply@euphoriauniverse.com` | Verification and password-reset mail | none | Resend |
| `chapters@euphoriauniverse.com` | New-chapter announcements (future feature) | Email Routing | Resend |
| `hello@euphoriauniverse.com` | Press and partnerships | Email Routing | inbox |

- [ ] Email Routing adds MX records on the root domain. Confirm no other mail service uses the root domain first.
- [ ] Update `SUPPORT_EMAIL` / `EMAIL_REPLY_TO` (Worker), `support_email` (Admin → Settings) and `VITE_SUPPORT_EMAIL` (GitHub variable).

## 11. Production deployment procedure

Two phases. The UI stays hidden until the backend is verified in production.

### Phase A: backend live, UI hidden

1. [ ] Owner approval of §1 upgrades, and of this deployment.
2. [ ] Staging rehearsal passed (§12).
3. [ ] Upgrades done; R2 bucket created (§5); Stripe live configured (§7); Resend verified (§9).
4. [ ] Set Worker secrets on the production Worker (§4). Setting secrets before the code uses them is harmless.
5. [ ] On `feat/manga-platform`, replace the root `wrangler.jsonc` with the block below (validated with `wrangler deploy --dry-run` during development), filling in the Supabase URL/anon key and live price id:

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "euphoria-universe-site",
  "main": "apps/edge/src/index.ts",
  "compatibility_date": "2026-06-25",
  "compatibility_flags": ["nodejs_compat"],
  "routes": [{ "pattern": "euphoriauniverse.com", "custom_domain": true }],
  "workers_dev": true,
  "assets": {
    "directory": "./apps/site/dist",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    // Only these paths run the Worker; every other request is served as a
    // static asset exactly as today (free, and no Worker invocation).
    "run_worker_first": ["/api/*", "/media/*"]
  },
  "r2_buckets": [{ "binding": "MEDIA", "bucket_name": "euphoria-manga-prod" }],
  "triggers": { "crons": ["17 7 * * *"] },
  "vars": {
    "ENVIRONMENT": "production",
    "PUBLIC_SITE_URL": "https://euphoriauniverse.com",
    "SUPABASE_URL": "<production project URL>",
    "SUPABASE_PROJECT_REF": "<production project ref>",
    "PRODUCTION_SUPABASE_PROJECT_REF": "<production project ref>",
    "SUPABASE_ANON_KEY": "<production anon key>",
    "STRIPE_MODE": "live",
    "STRIPE_PRICE_ID": "<price_… live>",
    "STRIPE_PRICE_ID_YEARLY": "<price_… live yearly>",
    "STRIPE_TAX_MODE": "managed_payments",
    "STRIPE_PROMOTION_CODES": "off",
    "PAST_DUE_GRACE_DAYS": "7",
    "MEDIA_URL_TTL_SECONDS": "900",
    "EMAIL_PROVIDER": "resend",
    "EMAIL_FROM": "EUPHORIA <noreply@euphoriauniverse.com>",
    "EMAIL_REPLY_TO": "support@euphoriauniverse.com",
    "SUPPORT_EMAIL": "support@euphoriauniverse.com"
  },
  "observability": { "enabled": true }
}
```

6. [ ] Open a PR `feat/manga-platform → master`. CI runs tests, typecheck and card validation. Review the diff, then merge (owner).
7. [ ] On merge: `supabase-migrations.yml` applies the migration (§6) and `deploy-cloudflare.yml` deploys the Worker plus assets. `VITE_MANGA_PLATFORM` is still unset, so visitors see the same site.
8. [ ] Verify `https://euphoriauniverse.com/api/health` → `environment: production`, `supabase: true`, `stripe.configured: true`, `stripe.livemode: true`, `email: "resend"`, `mediaSigning: true`, `mediaBucket: true`.
9. [ ] Verify the existing site: Home, Play, World/map, Cards, Shop (Fourthwall products load), Blog, `/beta/` (login and a match), Founder List signup, GA4 real-time page views.
10. [ ] Cloudflare → Security → WAF → Rate limiting. The Worker's own limits are per isolate only, so a global rule
    is needed. The Free plan allows **one** rule (IP-based, 10 s period), so make it cover everything dynamic:
    expression `(starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/media/"))`, more
    than **300 requests per 10 s** per IP → block for 10 s. A chapter is about 25 requests. Add stricter rules for
    `/api/account/verification*` and `/api/billing/*` if the plan is upgraded.
10a. [ ] Security headers and analytics hygiene:
    - `curl -sI https://euphoriauniverse.com/account | grep -iE "x-frame|content-security|strict-transport"` shows
      the `public/_headers` values.
    - GA4 → Admin → Data streams → (web) → Redact data: add the query parameters `token`, `code` and `next`. The site
      already strips them before gtag sees a URL; this is a second guard.
    - Keep "Page changes based on browser history events" off in Enhanced measurement (the site sends its own SPA
      page views).

### Phase B: open to readers

11. [ ] Grant admin (§6.7), set the admin PIN, upload the first chapters, and use **Preview as reader** on each.
12. [ ] Set GitHub variables `VITE_MANGA_PLATFORM=1` and `VITE_SUPPORT_EMAIL`, then run **Deploy hosted site to Cloudflare** manually (workflow_dispatch).
13. [ ] Live smoke test with a real card: sign up → verify email → subscribe → premium pages unlock → Manage billing → cancel (at period end) → refund yourself in Stripe → refund row appears in Admin → Overview.
14. [ ] Admin → Settings → **premium_enabled = on**. Checkout opens to everyone at this moment, not before.
15. [ ] Announce.

## 12. Final security and regression tests

Automated (must be green on the PR):
- [ ] `npm test`, which covers:
  - the Worker suite: manifest gating, signed media, no public URL for page images, webhook
    signature/idempotency/mode isolation/out-of-order, checkout guards, grants and deferred billing, no tax-mode
    fallback, uploads;
  - the **sandbox replay** (`apps/edge/test/stripe-sandbox-replay.test.ts`): real recorded Stripe events for
    payment, plan change, refund, renewals, cancellation, failed payment and dunning, duplicates and shuffled order;
  - the Postgres RLS suite (39 cases, including grants and imports, account-bound verification and admin MFA);
  - the rollback script, migration ordering and the site tests.
- [ ] `npm run typecheck`; `npm run validate:cards`.
- [ ] Flag-off build contains no platform code (`grep -l "/api/me" apps/site/dist/assets/*.js` is empty when `VITE_MANGA_PLATFORM` is unset).

Staging E2E (Stripe sandbox, staging Supabase; cards from Stripe's testing docs):
- [ ] Signup → verification email (dev outbox locally; Resend on hosted staging) → confirm **while signed in** → checkout `4242 4242 4242 4242` → webhook received → premium unlocks.
- [ ] Verification link opened signed out (asks to sign in) and signed in as another account (refused, link still works for its owner).
- [ ] From a country outside `premium_countries`: the Premium page says so and links the free chapters; checkout is refused.
- [ ] Re-send the same event from the Stripe dashboard: no duplicate effect (`stripe_events.attempts` increments).
- [ ] Payment failure (`4000 0000 0000 0341`): subscription `past_due`; access continues through the grace window, then ends.
- [ ] Cancel in the portal: `cancel_at_period_end`, access until period end. Refund and dispute test cards: rows recorded.
- [ ] Draft and scheduled chapters: 404 to the public, previewable only by an unlocked admin. A scheduled chapter appears at its time with no deploy.
- [ ] `/media/s/...` without, with a tampered, or with an expired signature: 403. A locked page never has a URL in the manifest.
- [ ] An admin whose session isn't unlocked (PIN + emailed code) is refused by the API; a normal user cannot write `manga_chapters`, `site_settings`, `subscriptions` or `access_grants` via the REST API with their own token.
- [ ] Built bundle contains no secrets: `grep -rE "service_role|sk_live|rk_live|whsec_" apps/site/dist` is empty.

Production regression (Phase A step 9, then again after Phase B): existing pages, `/beta/` login and rewards, Founder List insert, Fourthwall shop, GA4.

## 13. Rollback procedures

From least to most drastic:

| Problem | Action | Effect |
|---|---|---|
| Checkout misbehaving | Admin → Settings → `premium_enabled` off | New checkouts refused server-side immediately. Existing subscribers keep access. |
| Reader or UI bug | Unset `VITE_MANGA_PLATFORM`, re-run the deploy workflow | Site returns to the pre-launch pages. Worker, data and subscriptions untouched. |
| Worker bug | `npx wrangler rollback` (pick the previous version) or revert the merge commit on `master` | Previous Worker version serves within seconds. |
| Bad webhook processing | Fix forward; failed events stay in `stripe_events.last_error` and Stripe retries for 3 days. Use **Resend** in the Stripe dashboard after fixing. | No payment data lost; Stripe is the source of truth and the nightly cron reconciles. |
| Leaked signing key | Rotate `MEDIA_SIGNING_KEY` (`wrangler secret put`) | All outstanding image links expire at once; readers just reload. |
| Leaked Stripe or Supabase secret | Roll the key in the provider dashboard, then `wrangler secret put` | |
| Full removal (last resort) | Run `supabase/rollback/20261126170000_manga_platform_down.sql` by hand after `set euphoria.confirm_manga_rollback = 'yes';`, then `supabase migration repair --status reverted 20261126170000` | Drops only the manga platform's objects (tested). Protected tables and the Founder List are untouched. R2 objects remain. |

Before any database rollback, cancel or pause live subscriptions in Stripe and
tell subscribers. Refunds go through Stripe.

## 14. Premium outside Stripe: grants, gifts, founding members, Substack, promotions

A reader has Premium if they hold a paid subscription **or** a grant in force (`public.access_grants`).
- Grants are free, never renew and are managed in **Admin → Subscribers**. They need no paid service and no new
  infrastructure.
- Each grant has a kind: `complimentary`, `gift`, `founding_member` or `substack_migration`.
- Each grant has an optional end date. No end date means it never ends.
- **A grant can target an email address** that hasn't signed up yet.
  - It waits until an account verifies that exact address, then attaches itself. Until then it unlocks nothing.
  - Unclaimed grants are listed under "Waiting for sign-up", and can be withdrawn there.
- **Nobody pays twice.**
  - With an open-ended grant, checkout refuses (`already_premium`).
  - With a dated grant, the reader can subscribe at any time, and Stripe takes the first payment when the grant ends
    (`trial_end`). Checkout shows the time until then as a free period.
  - If the grant ends within 48 hours (Stripe's minimum), billing starts today.
  - Grants more than two years out can't be followed by a subscription yet (Stripe's 730-day limit).

Procedures:
- [ ] **Founding members / Kickstarter backers**: Admin → Subscribers → Import a list, kind "Founding member", using
  a CSV with an `email` column. An end date is optional.
- [ ] **Gifts** are granted by an admin with an end date. A purchasable gift, where the buyer pays and the
  recipient gets a grant, is **not built**. The schema is ready for it: a grant's `reference` is unique per kind, so
  a Checkout Session id would make it idempotent. It would be a one-off Checkout payment plus a webhook handler, and
  needs approval.
- [ ] **Substack migration** (full runbook, consent and an email template: [`docs/substack-migration.md`](docs/substack-migration.md)):
  1. Export your paid subscribers from Substack.
  2. Make sure each row has the subscriber's email and the **date their paid Substack time ends** (`ends_at`; a bare
     date means the end of that day, UTC). Add the column yourself if the export lacks it. Never guess dates: rows
     without one are rejected.
  3. Import with kind "Substack subscriber". Importing again updates end dates and never restores a revoked grant.
  4. **Stop Substack renewals** for migrated subscribers, so they aren't charged there as well. That happens on
     Substack's side, outside this system.
  5. Tell them to sign up with the same email and verify it.
- [ ] **Promotion codes**:
  1. Create the coupon and promotion code in the Stripe Dashboard.
  2. Set `STRIPE_PROMOTION_CODES=on` on the Worker. That is a config change, not a deploy of new code.

  Managed Payments accepts promotion codes (verified in the sandbox).
- **Complimentary access** works as before, from the account's "Grants" panel.

## 15. Launch readiness (2026-11-29)

Branch `feat/manga-platform`, **local commits only**. Nothing is pushed, merged or deployed, no live payment has
been made, and no paid service is active. `feat/bwf-homepage` is untouched. Budget: $0.

### 15.1 Completed and independently tested

**In a real browser** (headless Chrome over the DevTools protocol, on Stripe's real hosted pages, 2026-11-28):
- Stripe Checkout under Managed Payments for 24 simulated buyer countries: the methods and local prices shown.
- Payments: a US test card paid; a declined card was refused; China and Russia were refused at payment.
- 2026-11-29, following Stripe's Managed Payments test note (email, phone, card `4242 4242 4242 4242`), with the
  Worker's exact request:
  - Monthly: paid $4.99; the subscription is active; the card was saved to Link through the phone sign-up.
  - Annual with billing deferred 30 days (the grant and Substack path): $0.00 today, the subscription in its trial
    until the deferred date, then $49.99 a year.
  - Managed Payments verified on the invoices: Stripe is the issuer and liable for the tax. Tax was $0.00 in New
    York (`product_exempt`) and $0.53 on $4.99 in Seattle (`standard_rated`).
  - The test subscriptions were cancelled afterwards.
- **No EUPHORIA page has been tested in a real browser yet** (§15.2).

**Against the real Stripe sandbox, by script:**
- `node scripts/stripe-check-key.mjs` with the configured restricted key (2026-11-29):
  - Every operation the Worker needs works: customers, Checkout Sessions with Managed Payments, the portal,
    subscription, invoice and charge reads, and price reads.
  - The Checkout probes send the Worker's request field for field, at the Worker's API version
    (`2026-11-18.endive`): monthly, and annual with deferred billing. Stripe accepts both. A Worker test keeps the
    script and the Worker in step. Stripe's sample request pins `2025-03-31.basil`, which is older than
    `integration_identifier` (dahlia and later), so the Worker must not be moved to it.
  - Both prices verified: $4.99/month and $49.99/year, USD, `tax_behavior` exclusive, one active product, tax code
    `txcd_10303002` (provisional).
  - Correctly refused: product and price writes, subscription, charge and dispute writes, balance, payouts and
    webhook endpoints.
  - **Two problems:** the key grants Refunds and Payment Methods. Set both to None (§16). The probes were built so
    that they couldn't change anything.
- Sandbox replay: real recorded events (payment, plan change, refund, renewals, cancellation, failed payment and
  dunning, duplicates, shuffled order) through the webhook pipeline with real signatures.

**Automated, no network** (465 tests: Worker 101, Postgres RLS in PGlite 39, site in jsdom 325; typecheck clean):

| Area | Covered by |
|---|---|
| Pricing | $4.99/month and $49.99/year USD before tax, the same access on both, "About two months free"; checked against the real Stripe prices by the catalogue check |
| Checkout | Managed Payments with no forbidden parameters; tax mode is configuration, live needs it set explicitly, with no automatic fallback (503 `checkout_unavailable`); promotion codes off by default |
| Secrets | `apps/edge/.dev.vars` is ignored and has never been committed; the key check never prints the key; the built site contains no service or secret keys |
| Premium images can't be had by bypassing the reader | Locked pages get no URL **and no alt text**; signatures are bound to the key and expire; guessed, tampered, expired and cross-object URLs give 403; page images are never public (Worker and SQL); malformed paths give 404 |
| Browser and CDN cache isolation | All JSON is `no-store`. A signed page is browser-cached for no longer than its signature. The edge cache is read only after the signature check, and is purged locally on delete |
| Email ownership | Verification is bound to the account that asked for it (403 `wrong_account` otherwise, and the link survives for its owner) |
| Fail-closed configuration | Missing ENVIRONMENT = production; production takes live payments only; log mailer and dev outbox are development-only; short signing keys are refused |
| Admin access | Every admin route and table needs `app_admins` plus a session unlocked by the PIN and an emailed code; it can't be switched off |
| Country allowlist | Checkout refused outside `premium_countries` before any Stripe call; availability endpoint; invoices flagged by billing country, never auto-refunded |
| Catalogue check | Prices against labels; archived, wrong interval or currency, untaxed, split products; admin-only; nightly cron logs problems |
| Webhooks | Signatures, livemode isolation, an idempotent ledger, out-of-order convergence; `client_reference_id` can no longer create a customer link |
| Grants and Substack import | Idempotent CSV import; revoked grants are never restored; email-bound claims; deferred billing (48 h / 730 d bounds); no double charge |
| Analytics | Funnel, first-touch channels (Substack, WEBTOON), churn inputs, failed payments, gross/tax/refunds, MRR by interval, geography, completion rate |
| Site | Premium page states incl. "not sold here"; end-of-chapter Subscribe after free chapters; GA never receives tokens; Overview rendering |

### 15.2 Completed, not yet tested end to end

- [x] **Every EUPHORIA flow in a real browser**, desktop and phone-sized, **except the refund webhook** (run
  2026-11-29 on the free staging project, the local Worker and the Stripe sandbox; results in
  [`docs/staging.md`](docs/staging.md)):
  - registration, verification, login and password recovery, plus account ownership (a verification link only
    works for the account that asked for it);
  - free and premium reading, tampered URLs;
  - monthly and annual checkout through the Worker, success and decline, immediate access;
  - renewals and plan switches (test clocks), cancellation in the portal, expiry;
  - the billing portal; duplicate, forged and out-of-order webhook delivery;
  - mobile layout.

  Two bugs found and fixed (local commits): email confirmation sent no session (every confirmation refused), and a
  portal cancellation still read "Renews on". **Open:** the refund webhooks fail until the sandbox key gets Charges
  Read (§16). "Phone-sized" means Chrome emulation; real phones need the LAN step in that doc. Real inbox delivery
  is not covered (log mailer in development).
- [ ] `public/_headers` and the GA redaction on a deployed host (§11.10a).
- [ ] The country gate with Cloudflare's real `request.cf.country`. The logic is unit-tested; this needs a deployed
  Worker.
- [ ] The new Overview metrics on real data. The SQL is tested on PGlite and the page in jsdom.

### 15.3 Publishing readiness for chapters 1 and 2

Present and tested:
- **Chapters:** create and edit; bulk upload with ordering, retry and server-side file sniffing; reorder, replace
  and remove pages; spreads; alt text.
- **Release states:** draft, published and scheduled (no job needed); free or premium, with preview pages and an
  optional free-from date.
- **Reader:** RTL and LTR, paged and vertical, fullscreen (not on iPhone), reading progress, the mature gate, and
  the mobile reader (tap, swipe, zoom, safe areas).
- **Corrections:** unpublish and archive.

**No code blocker.** Owner actions:
- [ ] Mark chapter 1 **Featured**, or the hub shows the newest (premium) chapter first.
- [ ] Choose chapter 2's preview pages (default 3).
- [ ] Export pages as WebP, about 1600 px wide, quality 80–85. Originals are served as uploaded, so a PNG chapter
  can weigh 40–120 MB.

Launch-quality gaps (ours, not built, prioritised):
1. **Link previews and SEO.** Every chapter URL shares the generic site card, and the sitemap lists no chapters.
   The fix: Worker-rendered meta tags for released chapters, plus sitemap entries.
2. Return to the chapter after sign-up and checkout (`next` is lost).
3. Admin "preview as a reader" (admin preview currently unlocks every page).
4. Upload warnings for files over about 1.5 MB or wider than 2000 px.
5. A "chapter withdrawn" screen when a chapter is unpublished mid-read.
6. A series settings form (series fields are SQL-only today).

Fixed in this pass: the Subscribe button was missing at the end of free chapters.

### 15.4 Security review (independent audit, 2026-11-29)

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | Email verification not tied to the account that asked for it, so a pending Substack, gift or founding grant could be captured by registering the victim's address | Medium | **Fixed** (`ce2ddfb`) |
| 2 | Test-mode Stripe could sell real Premium in production; missing Stripe counted test rows | Medium | **Fixed** |
| 3 | Unset or misspelt ENVIRONMENT exposed the dev outbox (verification tokens); the log mailer wrote tokens to Workers Logs | Medium | **Fixed** |
| 4 | No HSTS, framing or nosniff headers; the verification token reached GA4 | Low | **Fixed**: `_headers`, GA redaction. **Open:** a full script CSP (post-launch, needs browser testing), and the GA4 redaction setting (§16) |
| 5 | Rate limits per isolate only; several database-backed routes unlimited; IPv6 rotation | Low | **Partly fixed**: IPv6 keyed by /64; limits on uncached public-asset lookups, `/api/me` and admin checks. **Open:** the global WAF rule (§11.10). Accepted: `/api/events` can be spammed into the analytics, not into money or access |
| 6 | Signed images browser-cached 24 h; no purge on delete | Low | **Fixed** (cache ≤ signature life; local purge). Accepted: other data centres' copies stay reachable only through signatures issued before the delete (≤ ~20 min) |
| 7 | Admin MFA could be switched off per admin | Low | **Fixed** (constraint) |
| 8 | Locked pages exposed alt text; volume and arc titles readable before release | Low | Alt text **fixed**. Accepted: don't create volume or arc rows with spoiler titles before announcing them |
| 9 | Checkout `client_reference_id` trusted for linking; entitlement ignores price ids; stale refund rows; concurrent duplicate events | Low | `client_reference_id` **fixed**. Accepted: one product per Stripe account; refunds only affect metrics; effects are idempotent. **Procedure:** when you withdraw a grant from a reader whose subscription is deferred to it, also cancel that subscription in Stripe |
| 10 | Malformed `%` escape crashed the request | Low | **Fixed** |
| 11 | No minimum length for `MEDIA_SIGNING_KEY` | Low | **Fixed** |
| — | Dependencies: react-router-dom 7.18.0 and zod 4.4.3 | High (npm) | **Fixed** (7.18.5, 4.6.7): `npm audit --omit=dev` reports 0. **Open:** 14 dev-tooling advisories (vitest, vite, esbuild, wrangler, sharp) that matter only on a dev machine or CI; update them in a separate change |

Open items and their gates (the TCG's browser-granted reward cards, server permissions, legacy Supabase keys, the PvP
integrity gap, Managed Payments live activation) are tracked in `docs/security-roadmap.md`. The production schema gap
is closed: the capture showed no cross-account exposure, and staging is proved identical. Since this audit, the Worker refuses any
Supabase project that isn't declared and provably non-production. It also reaches only its 10 manga tables and 8
functions.

Checked and sound: RLS on all 21 tables, security-definer functions with an empty `search_path`, cross-account
isolation, webhook signatures, session validation, secrets (none tracked; `.dev.vars` ignored), input validation,
CORS/CSRF. No DRM was added; readers are unaffected.

### 15.5 Infrastructure costs

The assumptions are deliberately rough, so re-estimate from Admin → Overview after a month.
- Each subscriber reads 4 chapters a month (about 90 Worker requests), and each brings about 5 free readers
  reading 1 chapter (about 25 requests each). That is **about 250 Worker requests per subscriber per month**.
- Supabase MAU is 1.5 × subscribers, and there is about 1 transactional email per subscriber per month.
- Stripe fees assume everyone is on the monthly plan with a US card (the worst case for fees).

| | Launch (≤ 100) | 1,000 subscribers | 10,000 | 100,000 |
|---|---|---|---|---|
| Worker requests / month | ~25k | ~250k | ~2.5M | ~25M |
| Cloudflare Workers Paid | $5 | $5 | $5 | ~$10 (15M over × $0.30/M, CPU within or just over 30M ms) |
| Cloudflare R2 (≤ 1 GB, Class B mostly edge-cached) | $0 | $0 | $0 | ~$0–5 |
| Supabase Pro | $25 | $25 | $25 + Small compute (~$5 after the $10 credit) | $25 + Medium compute (~$50 after credit) + 50k MAU over 100k × $0.00325 (~$163) ≈ **$238** |
| Supabase PITR (optional) | — | — | — | ~$100 for 7 days |
| Resend | $0 (Free: 3k/mo, 100/day) | $0 | $20 (Pro, 50k) | ~$65 (Pro + 50k × $0.90/1k) |
| **Infrastructure / month** | **≈ $30** | **≈ $30** | **≈ $55** | **≈ $315** (≈ $415 with PITR) |
| Gross (monthly plans) | ≤ $499 | $4,990 | $49,900 | $499,000 |
| Stripe fees ≈ 13 % (2.9 % + 30¢, Billing 0.7 %, Managed Payments 3.5 %) | ≤ $66 | ~$655 | ~$6,550 | ~$65,500 |

Per payment:
- **$4.99 monthly:** about **$0.66** in fees, leaving about $4.33.
- **$49.99 annual:** about $3.85, leaving about $46.14 (7.7 %).
- **Adjustments:** add 1.5 % for international cards, and $15 per dispute. Managed Payments charges its 3.5 % on
  the tax-inclusive total.

Infrastructure stays under 1 % of gross at every scale. The step-ups are:
- **Workers Paid:** recommended from launch. On the Free plan, a viral chapter would hit the 100k/day ceiling, and
  `/media/*` would answer 429.
- **Resend Pro:** once signups pass about 100 a day.
- **Supabase compute and MAU:** they grow from about 10k subscribers.

### 15.6 Launch blockers, by severity and dependency

1. **Stripe Managed Payments approval** (external, longest lead; request now, §8.1). Live product, prices, portal,
   webhook and restricted key follow it (§7).
2. **Product tax code** confirmed by an accountant (`txcd_10303002` stays provisional; alternative
   `txcd_10302003`).
3. **Legal review** of `/terms`, `/privacy` and `/subscription-terms`, including the price-display decision. A
   pre-tax "$4.99" headline is high-risk in the UK, EU and Australia (§15.7, `docs/premium-country-coverage.md`).
   Safe $0 option: sell only where a pre-tax display is allowed (US, CA, SG, ZA, ID) until localized
   tax-inclusive prices exist.
4. **Real-browser E2E** (§15.2): done on staging 2026-11-29, refunds included (11/11). The website sign-up runs
   (ownership, checkout, lifecycle) wait on staging's Confirm email setting (§16, `docs/staging-acceptance.md`).
5. **January approvals and setup:** Supabase Pro, Workers Paid, R2 (§1); Resend domain and Supabase SMTP (§9);
   secrets (§4); WAF rule (§11.10).
6. **Content:** chapters 1 and 2 uploaded and previewed; chapter 1 Featured; Amazon KDP Select check (§3).
7. **Merge and deploy**, by you (§11).

Merchandise stays on **Fourthwall**, unchanged. This codebase has no merchandise checkout or fulfilment.

### 15.7 Nonessential improvements (after launch)

- Localized, tax-inclusive price display per country, needed to sell in the UK, EU, Australia and Japan without
  legal risk.
- INR and BRL prices for UPI and Pix (`docs/payment-methods.md`).
- The §15.3 gaps, chapter SEO first.
- A full Content-Security-Policy; the global Workers Rate Limiting binding; the dev-tooling `npm audit fix`.
- Purchasable gift subscriptions (§14).

## 16. Everything that needs you

Nothing below happens without you. The items are in the order that unblocks the most.

**This week, at no cost**
- [ ] **Supabase follow-ups** (`docs/unified-accounts.md`). The preflight passed and the schema capture is in
  (2026-11-29). The read-only restriction for `service_role` is approved for staging only.
  - Confirm which projects and organisations exist (names only).
  - Run `supabase/verify/access_probe.sql` (read-only, counts only) in production, and save the CSV to
    `supabase/verify/`. Expect no `EXPOSED` rows and one `REVIEW` row (`pvp_matches_insert`).
  - **Take a backup now** and run the isolated restore test (`docs/backup-recovery.md`). Free has no automatic
    backups.
  - The PvP integrity fix (`docs/security-roadmap.md`, SR-8) is approved for staging and applied there (2026-11-29).
    Approve or decline it **for production** separately: it protects match behaviour (ENGINE_LOCK).
- [ ] **Stripe sandbox key** (Dashboard → Developers → API keys → `euphoria-edge-dev` → Edit). Charges can be read
  now (2026-11-29), and the refund checks passed (11/11). What's left is least privilege:
  - Charges and Refunds: **Read**, not Write.
  - **Refunds** and **Payment Methods**: **None**.

  Then `node scripts/stripe-check-key.mjs` should report no problems. Apply the same list to the live key (§7.4).
- [ ] **Staging Auth settings** (staging project → Authentication; `docs/staging.md` steps 4–5): **Confirm email
  OFF**, as in production (it was ON), and Site URL `http://localhost:5173` (it was `http://localhost:3000`).
- [x] ~~Choose the database for the browser tests~~: (b), the free staging project, set up 2026-11-29.
- [ ] **Managed Payments live check** (activated 2026-11-29; an **open external dependency** until confirmed). Work
  through the Dashboard checks and get Stripe Support's written confirmation (`docs/payment-methods.md`, "Live
  activation"). No live Checkout Session, no payment, no key. Send me the Settings → Managed Payments wording.
- [ ] **Send the Stripe Support questions** in `docs/payment-methods.md` (10), plus this one: if the Stripe account
  is connected to Substack, does that affect Managed Payments eligibility?

**Decisions**
- [ ] **Where Premium is sold** (Admin → Settings): keep the default (Stripe-taxed countries), or narrow it to the
  pre-tax-display-safe preset (US, CA, SG, ZA, ID) until tax-inclusive prices exist. Decide with the legal review.
- [ ] Price display for the UK, EU, Australia and Japan: tax-inclusive local prices (needs building and new Stripe
  prices) or not selling there yet.
- [ ] INR and BRL prices for UPI and Pix: recommended later, not at launch.
- [ ] Chapter 2's preview pages; chapter 1 Featured.

**Accountant and legal**
- [ ] Final tax code (`txcd_10303002` or `txcd_10302003`).
- [ ] Obligations in the 48 countries where the indirect tax would be EUPHORIA's, if you ever widen past the Stripe-taxed list (§8.3).
- [ ] Legal review of the three legal pages, the price display, and the Substack switch wording.

**January (paid, each needs your approval)**
- [ ] Supabase Pro, Cloudflare Workers Paid, R2 (§1): about $30/month.
- [ ] Resend: account and domain verification (free tier), and Supabase SMTP (§9).
- [ ] Production secrets (§4), the WAF rule (§11.10), and the GA4 redaction setting (§11.10a).

**Substack** (after Premium is live; `docs/substack-migration.md`)
- [ ] Export, prepare the CSV with end dates, import, stop Substack renewals, and email subscribers.

**Launch**
- [ ] Review the branch and approve the PR. Merging and deploying are yours (§11 Phase A and B).
- [ ] Live smoke test with your own card (§11.13), then `premium_enabled` on.

## 17. January deployment checklist (consolidated)

One pass, in order. Each step points to its detail; nothing here is new. Steps marked **(you)** need the owner, and
anything paid or live needs approval first. The staging acceptance report is
[`docs/staging-acceptance.md`](docs/staging-acceptance.md).

**A. Before January, at no cost**

1. [ ] **(you)** Fix the Stripe sandbox key and the staging Auth settings (§16). Then finish the refund and website
   sign-up runs: `node scripts/e2e/run-all.mjs`. Every suite passes.
2. [ ] **(you)** Managed Payments written confirmation (§8.1, §16). This is the longest lead.
3. [ ] **(you)** Accountant: the tax code. Legal: the three legal pages, the price display, and the **refund policy
   wording**. The page still says "[refund policy to be confirmed]". As built, a refund never changes access by
   itself; access ends when the subscription is cancelled in Stripe (`scripts/e2e/refunds.mjs`). The wording must
   match that, or the code must change before launch.
4. [ ] **(you)** Production backup and isolated restore test (`docs/backup-recovery.md`).
5. [ ] **(you)** Decide each prepared database fix for production (`docs/production-fixes.md`):
   - PvP integrity (ENGINE_LOCK);
   - TCG tables read-only for server keys;
   - `admin_find_users` with `cancel_at`.

   Approved fixes become migrations in the launch PR.

**B. Accounts and paid upgrades (approve each, §1)**

6. [ ] **(you)** Supabase Pro, Cloudflare Workers Paid, the R2 bucket `euphoria-manga-prod` (§5). About $30 a month.
7. [ ] **(you)** Resend account (free tier), the sending domain verified (SPF, DKIM, bounce MX), and DMARC at `p=none`
   (§9, `docs/email-delivery.md` §1).

**C. Configuration (no deploy yet)**

8. [ ] **(you)** Stripe live (§7):
   - product, both prices, the portal, and the webhook endpoint with the same 21 events as staging
     (`scripts/e2e/README.md`);
   - a restricted live key with the staging key's permission list: Charges and Refunds **Read**, Refunds and
     Payment Methods **None**. Compare it in the Dashboard with the sandbox key that
     `node scripts/stripe-check-key.mjs` passed. The script itself only accepts sandbox keys.
9. [ ] **(you)** Production Worker secrets (§4), including `RESEND_API_KEY`, `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET` and `MEDIA_SIGNING_KEY`. Set them with `npx wrangler secret put`, never in a file.
10. [ ] Root `wrangler.jsonc` production block (§11.5), with the email vars as in `docs/email-delivery.md` §2.
11. [ ] **(you)** Supabase production Auth (§6.6, `docs/email-delivery.md` §3):
    - Confirm email **OFF**;
    - Site URL `https://euphoriauniverse.com`;
    - the `/account/update-password` redirect;
    - custom SMTP through Resend.
12. [ ] **(you)** Real inbox test of verification and recovery mail (`docs/email-delivery.md` §4). SPF, DKIM and
    DMARC must pass.

**D. Database, read-only first (§6)**

13. [ ] **(you)** The same day as the merge, read-only:
    - a backup;
    - `row_counts.sql`;
    - `manga_preflight.sql` (no `STOP` rows);
    - `schema_capture.sql` and its compare.

    Save every output.
14. [ ] In the PR:
    - `APPLIED_TO_PRODUCTION` gets `20261126170000`;
    - each approved fix from step 5 is copied to `supabase/migrations/` with a later version
      (`docs/production-fixes.md`, "Applying").

**E. Final rehearsal on staging**

15. [ ] Stack up (`scripts/e2e/README.md`), then `node scripts/e2e/run-all.mjs`: isolation, ownership, admin, reader,
    checkout, lifecycle and refunds all pass. Then `node scripts/e2e/reset-credentials.mjs`.
16. [ ] Tests pass: `npx vitest run packages/core apps/site apps/edge` and `npm run typecheck`.

**F. Deploy (Phase A: backend live, UI hidden, §11)**

17. [ ] **(you)** PR `feat/manga-platform → master`. Review it, then merge it. CI applies the migrations
    (`supabase db push`) and deploys the Worker and assets.
18. [ ] Check `/api/health`: production, Supabase, Stripe live, `email: "resend"`, media signing and the bucket
    (§11.8).
19. [ ] Check the existing site and the beta (§11.9).
20. [ ] Check the database after the migration (§6.5). The preflight's fingerprints change only where an approved fix
    says (`docs/production-fixes.md`, step 6). `access_probe.sql` shows no `EXPOSED` rows.
21. [ ] **(you)** The WAF rate-limit rule, the security headers and the GA4 redaction (§11.10, §11.10a).

**G. Open to readers (Phase B)**

22. [ ] **(you)** First admin and PIN, then chapters uploaded and previewed as a reader (§6.7, §11.11).
23. [ ] **(you)** `VITE_MANGA_PLATFORM=1` and `VITE_SUPPORT_EMAIL`, then the hosted-site deploy (§11.12).
24. [ ] **(you)** Live smoke test with your own card (§11.13):
    - sign up and verify through the real inbox;
    - subscribe, and the premium pages unlock;
    - cancel in the portal: Admin → Subscribers says "Ends <date>" (if fix 3 is approved);
    - refund yourself, and the refund appears in Admin → Overview.
25. [ ] **(you)** `premium_enabled` on. Announce.

**If something goes wrong:** follow §13 for the site, Worker and Stripe. Each database fix has its own rollback
(`docs/production-fixes.md`, "Rolling back"). The manga migration is additive; its rollback is in §13.
