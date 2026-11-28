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
§13 Rollback procedures

---

## 1. Paid upgrades required (approve each one)

| # | Upgrade | Why it is needed | Approved |
|---|---|---|---|
| 1 | **Supabase Pro** on the production organization | Daily backups, no free-tier pausing, higher Auth/DB limits, before money depends on the database | ☐ |
| 2 | **Cloudflare Workers Paid** | Each manga page image is a Worker request. The free plan's 100,000 requests/day is roughly 5,000 chapter reads/day. Paid includes 10M/month. Static pages stay free either way. | ☐ |
| 3 | **Enable R2** on the Cloudflare account (metered; free tier below) | Private storage for chapter pages and covers | ☐ |
| 4 | **Stripe live mode** (no monthly fee; per-transaction fees) | Taking real payments | ☐ |
| 5 | **Resend** (free tier at first) | Verification and transactional email from the brand domain | ☐ |

Not needed: business email mailboxes (§10 uses free forwarding), any
Fourthwall change, any new framework or host.

## 2. Estimated monthly expenses

Fixed costs (verify current prices before purchase; sources at the end of this section):

| Item | Estimate | Notes |
|---|---|---|
| Supabase Pro | **$25.00** | Includes $10/month compute credit, which covers one Micro project (production). **Keep the staging project in a separate free organization**: every extra project in a Pro org adds ≥ $10/month. |
| Cloudflare Workers Paid | **$5.00** | |
| Cloudflare R2 | **$0.00** at launch scale | Free each month: 10 GB-month storage, 1M Class A (writes), 10M Class B (reads); egress is free. A 20-page chapter at ~400 KB/page ≈ 8 MB, so 100 chapters ≈ 0.8 GB. Above the free tier: $0.015/GB-month, $4.50/M writes, $0.36/M reads. |
| Resend | **$0.00** | Free tier: 100 emails/day (Resend's blog states 3,000/month). Upgrade when signups outgrow it. |
| Email receiving (Cloudflare Email Routing) | **$0.00** | Forwarding only; see §10. |
| **Fixed total** | **≈ $30 / month** | |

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
| `ENVIRONMENT` | `production` |
| `PUBLIC_SITE_URL` | `https://euphoriauniverse.com` |
| `SUPABASE_URL` | production project URL (public) |
| `SUPABASE_ANON_KEY` | production anon key (public; already shipped in the site bundle) |
| `STRIPE_MODE` | `live` (the Worker rejects a test key in live mode and vice versa) |
| `STRIPE_PRICE_ID` | live `price_…` for EUPHORIA Premium monthly |
| `STRIPE_PRICE_ID_YEARLY` | live `price_…` for EUPHORIA Premium yearly (leave unset to sell monthly only) |
| `STRIPE_TAX_MODE` | `managed_payments` if approved (§8), else `stripe_tax` or `none` |
| `PAST_DUE_GRACE_DAYS` | `7` |
| `MEDIA_URL_TTL_SECONDS` | `900` |
| `EMAIL_PROVIDER` | `resend` |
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
| `MEDIA_SIGNING_KEY` | new random value: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never reuse the development value. |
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

1. [ ] Rehearse on the staging project first: apply it, run the staging E2E list (§12), and confirm the beta still signs in against staging.
2. [ ] Back up production. After the Pro upgrade, confirm a fresh daily backup exists, and also take a manual dump: `supabase db dump --linked -f backup-pre-manga.sql` (data: add `--data-only -f backup-pre-manga-data.sql`). Store it off-repo.
3. [ ] Record baselines: `select count(*) from interest_signups;` plus counts for `profiles`, `owned_cards`, `reward_events`.
4. [ ] Apply. The normal path is the merge to `master` (§11), where `.github/workflows/supabase-migrations.yml` runs `supabase db push`. The manual alternative is `supabase db push --linked` with the CLI linked to production.
5. [ ] Verify: the 21 new tables exist with RLS enabled; baseline counts are unchanged; a beta login and reward claim still work; a Founder List signup still inserts.
6. [ ] Auth settings (Supabase → Authentication). **Keep "Confirm email" OFF** (ENGINE_LOCK). Add `https://euphoriauniverse.com/account/update-password` to Redirect URLs. Configure custom SMTP with Resend (§9) so password-reset emails reach real users; Supabase's built-in sender only delivers to project team addresses.
7. [ ] Grant the first admin in the SQL editor: `insert into public.app_admins (user_id, note) values ('<your auth user id>', 'owner');`. Admin requires an MFA-verified session: enroll TOTP on first visit to `/admin`.
8. [ ] In the repo, append `"20261126170000"` to `APPLIED_TO_PRODUCTION` in `packages/core/test/migration-order.test.ts`.

## 7. Stripe live configuration

The sandbox has all of this already (docs/manga-platform.md §2 lists the ids and the CLI commands; rerun them with `--live`).

1. [ ] **Product**: "EUPHORIA Premium", with two prices on the same product:
   - **$4.99 USD monthly**, lookup key `euphoria_premium_monthly`;
   - **$49.99 USD yearly**, lookup key `euphoria_premium_yearly`. [yearly amount to be confirmed]
   - **Product tax code**, to confirm with your accountant. Both candidates are eligible for Managed Payments: `txcd_10303002` Digital Magazines/Periodicals, viewable only, subscription (the sandbox uses it), or `txcd_10302003` Digital Books, viewable only, subscription. ([Stripe tax codes](https://docs.stripe.com/tax/tax-codes))
   - **Tax behaviour**: decide whether the listed prices include tax (Tax settings → *Include tax in prices*). Unless set, Managed Payments adds tax on top of $4.99 / $49.99. [decision pending]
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
4. [ ] **Restricted key** `rk_live_…` with only: Customers **Write**, Checkout Sessions **Write**, Customer portal **Write**, Subscriptions **Read**, Invoices **Read**, Charges **Read**. Everything else **None**. (The product, prices and portal configuration are made once with the Stripe CLI, never by the Worker.)
5. [ ] **Revenue recovery**: Smart Retries on; retry window ≤ 7 days to match `PAST_DUE_GRACE_DAYS`; after all retries fail, **cancel the subscription**. Send emails for failed payments and expiring cards.
6. [ ] Statement descriptor `EUPHORIA`; email receipts on; Radar default rules.
7. [ ] Keep test and live strictly separate: the staging/dev Worker uses only `sk_test_…`/`rk_test_…`. The Worker ignores webhook events whose `livemode` differs from its own, and entitlement checks are scoped by livemode.

## 8. Managed Payments eligibility (Stripe as merchant of record)

Per Stripe's documentation ([eligibility](https://docs.stripe.com/payments/managed-payments/eligibility), [overview](https://docs.stripe.com/payments/managed-payments)):

- [ ] Eligibility is decided by a **Stripe review** of business type and geography; request it from the Dashboard early in January.
- [ ] **Direct integration only**: no Connect platforms, Express accounts or platform-controlled accounts. (EUPHORIA's integration is direct.)
- [ ] Sells **digital products** (SaaS, software, digital content/downloads) with an **eligible product tax code**. Ineligible codes fail at checkout.
- [ ] Uses **Stripe Checkout**. The Worker already omits the parameters Managed Payments forbids (`automatic_tax`, `customer_update`, `tax_id_collection`, `payment_method_types`, `invoice_creation`); this is unit-tested.
- [ ] Fee: **3.5%** of each successful transaction including indirect tax, on top of processing. Stripe handles global indirect tax and dispute submissions; the dispute fee itself remains EUPHORIA's.
- **Where readers can buy**: customers in any country except Stripe's restricted list: Ascension Island, China, Cuba, Iran, Kosovo, North Korea, Russia, Syria and Tristan da Cunha. Of the 100 most populous countries, China, Russia, Iran, North Korea and Syria can't buy. Stripe enforces this at checkout; no code is involved.
- **Local currencies**: Adaptive Pricing is always on with Managed Payments, so readers see and pay in their own currency while the prices stay in USD. The Worker must not send `adaptive_pricing`.
- [ ] **Link is the seller of record**. Checkout and receipts say "Sold through Link"; Link sends the receipts, invoices and renewal emails, and gives readers subscription management and payment support. Before launch, update the Premium FAQ ("Who handles my payment?") and the Subscription Terms draft to say so.
- Stripe can refund within 60 days, and may ask you product questions. If you don't answer within 48 hours, it may refund without your approval.
- Verified in the sandbox on 2026-11-28: Stripe accepted a subscription Checkout Session with `managed_payments[enabled]=true`, a Customer created beforehand, our metadata and the `integration_identifier`.
- If not approved: set `STRIPE_TAX_MODE=stripe_tax` (Stripe calculates and collects; registrations and filings are yours) or `none` while below nexus thresholds, **after consulting an accountant**. No code change either way.
  - Selling digital subscriptions abroad can create VAT/GST registration duties in many countries. Use Stripe Tax's threshold monitoring and your accountant to decide where to register, and record each registration in Stripe (Tax → Locations). Stripe collects nothing where no registration is recorded.
  - Without Managed Payments, fraud and disputes are yours: also subscribe to `radar.early_fraud_warning.created` and decide how to act on it (Stripe recommends handling it). The Worker doesn't handle it yet.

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
    "SUPABASE_ANON_KEY": "<production anon key>",
    "STRIPE_MODE": "live",
    "STRIPE_PRICE_ID": "<price_… live>",
    "STRIPE_PRICE_ID_YEARLY": "<price_… live yearly>",
    "STRIPE_TAX_MODE": "managed_payments",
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
10. [ ] Cloudflare → Security → WAF: add rate-limiting rules for `/api/account/verification*`, `/api/billing/*` and `/api/events` (the Worker's own limits are per isolate only).

### Phase B: open to readers

11. [ ] Grant admin (§6.7), enroll MFA, upload the first chapters, and use **Preview as reader** on each.
12. [ ] Set GitHub variables `VITE_MANGA_PLATFORM=1` and `VITE_SUPPORT_EMAIL`, then run **Deploy hosted site to Cloudflare** manually (workflow_dispatch).
13. [ ] Live smoke test with a real card: sign up → verify email → subscribe → premium pages unlock → Manage billing → cancel (at period end) → refund yourself in Stripe → refund row appears in Admin → Overview.
14. [ ] Admin → Settings → **premium_enabled = on**. Checkout opens to everyone at this moment, not before.
15. [ ] Announce.

## 12. Final security and regression tests

Automated (must be green on the PR):
- [ ] `npm test`: Worker suite (manifest gating, signed media, webhook signature/idempotency/mode isolation/out-of-order, checkout guards, uploads), Postgres RLS suite (31 cases), rollback script, migration ordering, site tests.
- [ ] `npm run typecheck`; `npm run validate:cards`.
- [ ] Flag-off build contains no platform code (`grep -l "/api/me" apps/site/dist/assets/*.js` is empty when `VITE_MANGA_PLATFORM` is unset).

Staging E2E (Stripe sandbox, staging Supabase; cards from Stripe's testing docs):
- [ ] Signup → verification email (dev outbox) → confirm → checkout `4242 4242 4242 4242` → webhook received → premium unlocks.
- [ ] Re-send the same event from the Stripe dashboard: no duplicate effect (`stripe_events.attempts` increments).
- [ ] Payment failure (`4000 0000 0000 0341`): subscription `past_due`; access continues through the grace window, then ends.
- [ ] Cancel in the portal: `cancel_at_period_end`, access until period end. Refund and dispute test cards: rows recorded.
- [ ] Draft and scheduled chapters: 404 to the public, previewable only by an MFA-verified admin. A scheduled chapter appears at its time with no deploy.
- [ ] `/media/s/...` without, with a tampered, or with an expired signature: 403. A locked page never has a URL in the manifest.
- [ ] Admin without MFA (aal1) is refused by the API; a normal user cannot write `manga_chapters`, `site_settings`, `subscriptions` or `access_grants` via the REST API with their own token.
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
