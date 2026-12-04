# Staging and end-to-end testing at $0

Prepared on 2026-11-29. Every step here is free, and none of it touches production. **Nothing here activates
billing.** The items marked "needs approval" stay off until the owner says otherwise. Prices and limits were read
from the providers' public pages on 2026-11-28; check them again before relying on them.

## What each free tier gives (and where it stops)

| Service | Free allowance | Limits that matter for staging | Source |
|---|---|---|---|
| **Supabase Free** | 2 active projects (across all your orgs), 500 MB database, 1 GB storage, 50,000 MAU, 5 GB + 5 GB egress | Pauses after **1 week without activity** (restore from the dashboard). **No backups.** Built-in auth email: **2 per hour, team members' addresses only.** Custom SMTP is allowed (starts at 30/hour). | supabase.com/pricing, docs/guides/auth/auth-smtp |
| **Cloudflare Workers Free** | 100,000 Worker requests/day (reset at midnight UTC), 10 ms CPU per request. Static assets are free and don't count. | Past the limit: error 1027, or **429 on `/api/*` and `/media/*`** (our `run_worker_first` paths). **Don't enable "Workers Cache"**: it starts billing static-asset requests. | developers.cloudflare.com/workers/platform/limits, …/pricing |
| **Cloudflare R2** | 10 GB-month, 1M Class A, 10M Class B operations a month; free egress | **Needs an "R2 subscription" bought through a checkout flow before any bucket exists**, even at $0. Community reports say a card is required (officially unconfirmed). **Needs approval.** | developers.cloudflare.com/r2/get-started, /r2/pricing |
| **R2 in `wrangler dev`** | Simulated on your machine by Miniflare | No bucket, no subscription, "do[es] not affect … billing". **This is what local testing uses.** | developers.cloudflare.com/r2/local-development |
| **Stripe sandbox** | Free | Test cards only. Apple Pay and Google Pay need a real card in a real wallet even in the sandbox. | docs.stripe.com/testing |
| **Resend Free** | 3,000 emails/month, 100/day, 1 domain | Delivering to anyone but yourself needs a verified sending domain (DNS records, free on Cloudflare) | resend.com/pricing |
| **Cloudflare Email Routing** | Unlimited inbound forwarding | Receiving only. Cloudflare Email Sending on Workers Free reaches verified addresses only. | developers.cloudflare.com/email-service |

**Is local R2 simulation enough for initial testing?** Yes. `npm run edge:dev` runs the Worker with Miniflare R2 on
disk (`apps/edge/.wrangler/state`), so uploads, signed page images, the edge-cache code paths and the cron all run
locally with no Cloudflare billing. What local mode can't show is behaviour that only exists on Cloudflare's network:
the real CDN cache, `request.cf.country` (the tests and `?country` handling cover the logic), and WAF rules.

## Choose the database for the browser tests (owner decision)

The real-browser tests need a Supabase backend: sign-up, sign-in, password recovery, RLS and the Worker's queries
all go through it. **Never the production project**: the one Supabase project in use today is production, shared
with the live TCG beta (see [`unified-accounts.md`](unified-accounts.md)).

The old "feedback-preview" project is inactive and set aside (owner, 2026-11-29), so staging is a **new free project
in its own organisation**. Supabase Free counts **active** projects (2), so production plus staging fit. Don't restore
feedback-preview while staging is active.

| | (a) Local Supabase (Docker in WSL) | (b) Free hosted staging project |
|---|---|---|
| Cost | $0 | $0 |
| Email | **All auth email captured locally** (Inbucket), so password recovery works for any test address | Built-in sender reaches only your own team address, 2/hour. Resend SMTP (free, needs a verified domain) for more testers. |
| Reset between runs | `supabase db reset` | A new project, or re-run the setup by hand |
| Setup | Supabase CLI plus Docker in WSL. **I tried to set this up in this session; downloading and running the Supabase CLI was blocked by the session's safety policy, so it needs your explicit go-ahead, or you run the steps yourself.** | About 15 minutes in the Supabase dashboard (below) |
| Real phones on your Wi-Fi | Possible (bind to the LAN) | Possible (bind to the LAN) |

Either way the Worker and site run locally, R2 is simulated, and Stripe is the sandbox. Option (b) is the fastest
path; (a) is the better test bench.

### Separate credentials and synthetic data

Staging shares **nothing** secret with production. Every value below is created for staging, and a leaked or revoked
staging value can't reach production.

| | Local and staging | Production |
|---|---|---|
| Supabase project | `euphoria-staging`, in the org `EUPHORIA staging` (or a local stack) | the existing project |
| Supabase keys and database password | staging's own: anon or publishable, service_role or `sb_secret_…`, DB password | production's |
| Accounts | **synthetic only**: `scripts/staging/seed-synthetic.mjs` creates them on reserved, undeliverable domains (example.com, `.test`, `.example`, `.invalid`) | real players and readers |
| Admin | a synthetic admin candidate, promoted by hand, with its own PIN (set by `admin.mjs`) | your real admin account |
| Auth signing | staging's own JWT signing keys (new projects use asymmetric keys, verified through JWKS) | production's |
| Stripe | the sandbox account "Euphoria Universe sandbox" with its restricted `rk_test_` key. For the hosted staging Worker later, a **separate** restricted sandbox key (`euphoria-edge-staging`) and its own webhook secret. | live account, `rk_live_` key, live webhook |
| `MEDIA_SIGNING_KEY` | its own random value | its own random value |
| Email | development: the local outbox; hosted staging: Resend or not configured | Resend on the production domain |

Rules:
- **Never copy production rows into staging**: no table exports, no data restore from a production backup. A
  *schema-only* restore is fine (`backup-recovery.md`).
- Sign up only synthetic accounts. When a test needs a real inbox (Supabase's built-in email reaches team members
  only), use your own address, never a reader's.
- To check that staging holds synthetic data only (read-only, staging's SQL editor):

  ```sql
  select email, created_at from auth.users
   where email !~* '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$'
   order by created_at;
  ```

  Expect no rows, or only your own address.

### Safeguards against reaching production by accident

- **The Worker** (`apps/edge/src/target.ts`, used by `loadConfig`): outside production, a hosted Supabase project is
  used only when `SUPABASE_URL` is the project named in `SUPABASE_PROJECT_REF` **and** differs from
  `PRODUCTION_SUPABASE_PROJECT_REF`. A missing ref fails closed: Supabase stays off (503 `not_configured`) and
  `/api/health` says why. A legacy key from another project is refused too, and a secret key in the
  `SUPABASE_ANON_KEY` slot. Production must name its own project, so it can't be pointed at staging either.
- **The site and TCG dev servers** (`scripts/lib/supabase-dev-guard.ts`): `vite` refuses to start when
  `VITE_SUPABASE_URL` is not a declared non-production project. Put `SUPABASE_PROJECT_REF` and
  `PRODUCTION_SUPABASE_PROJECT_REF` in the app's `.env.local` (no `VITE_` prefix, so they never reach the bundle).
  To use production on purpose for one session, set `EUPHORIA_ALLOW_PRODUCTION_DEV=1` in the shell; a file can't
  set it. Any command refuses to bundle a secret key.
- **The seed script** uses the same guard and dry-runs unless given `--apply`.
- **SQL**:
  - `supabase/staging/tcg_baseline.sql` refuses to run on a project that already has TCG tables or accounts.
  - Five files refuse any project with an account outside the reserved test domains, which means any project with
    real players: `supabase/staging/access_matrix.sql`, `supabase/staging/default_privileges.sql`, and the three
    proposals approved for staging only (`supabase/proposed/tcg_tables_read_only_for_service_role.sql`,
    `pvp_integrity.sql` and `admin_find_users_cancel_at.sql`). Their production versions, without the guard, wait
    for approval in `supabase/proposed/production/` (`docs/production-fixes.md`).
  - `node scripts/e2e/isolation.mjs` re-checks all of this, read-only, and never contacts production.
  - The preflight, the schema capture, the access probe and the row counts are read-only transactions.
- **The CLI**: never `supabase link` this repo to staging. The linked project is easy to confuse with production,
  and pushes to `master` are what apply migrations to production.
- **Refs are not secrets.** Each one is the subdomain of the project's URL
  (`https://<ref>.supabase.co`); the GitHub preview workflows already use the same pair of variables.

### Option (b), step by step (free hosted staging project)

1. **Supabase → New organization**, plan **Free**, name `EUPHORIA staging`. A separate org keeps staging off the
   January Pro bill: every extra project in a Pro org costs at least $10/month.
2. **New project** `euphoria-staging` in that org; pick the region nearest you; save the database password in your
   password manager. Note its ref (the subdomain of its URL).
3. **SQL editor**, in this order:
   1. paste `supabase/staging/default_privileges.sql` → **Run**. New projects are "secure by default": a new table
      grants the API roles only TRUNCATE/REFERENCES/TRIGGER and a new function nothing, while production has the
      classic GRANT ALL defaults that some migrations rely on (the PvP tables, `feedback_reports`,
      `touch_updated_at()`, three manga server functions, the analytics sequence). Found on staging 2026-11-29, when
      the schema comparison differed in exactly those grants. If the baseline already ran, run it anyway: it repairs
      those grants. It refuses once the approved read-only fix is applied, so run it first;
   2. paste `supabase/staging/tcg_baseline.sql` → **Run** (the hand-made TCG tables; it refuses anything but an
      empty project);
   3. each file in `supabase/migrations/`, in filename order: PvP, feedback, PvP grants, then the manga platform.

   The baseline is **generated from production's schema capture** (2026-11-29) by `scripts/staging/capture.mjs`. A
   test builds 2 and 3 on Postgres and proves the result identical to production for all nine TCG and site tables:
   columns, constraints, indexes, RLS, policies, triggers, functions, grants and Realtime
   (`production-schema.md`).
4. **Authentication → Sign In / Providers → Email**: keep **Confirm email OFF** (same as production, ENGINE_LOCK).
   The site's own verification email does the checking. **On 2026-11-29 staging had it ON** (the project default):
   sign-up through the site then fails (Supabase's own confirmation mail, rate-limited: 400/429). The browser run
   created its accounts through the admin API instead and reported the setting. Switch it off.
5. **Authentication → URL Configuration**: Site URL `http://localhost:5173`. Redirect URLs:
   `http://localhost:5173/account/update-password` and `http://127.0.0.1:5173/account/update-password`.
   On 2026-11-29 the Site URL was still the default `http://localhost:3000`. The redirect URLs were right, so
   recovery worked, but set it so that any link falling back to the Site URL lands on the site.
6. **Admin unlock**: admins unlock `/admin` with a PIN and a code emailed to `ADMIN_CODE_EMAIL`, in every environment
   (`20261205130000_admin_unlock.sql`). On staging the Worker needs Resend (`RESEND_API_KEY`, `EMAIL_FROM` on a verified
   domain) for those codes; locally they land in the dev outbox.
7. **Project Settings → API Keys / Data API**: copy the Project URL, the anon (publishable) key and the service_role
   (secret) key. Put them **only** in these git-ignored files, and never paste them into a chat:
   - `apps/edge/.dev.vars`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
     `SUPABASE_PROJECT_REF` (staging's ref), `PRODUCTION_SUPABASE_PROJECT_REF` (production's ref), and
     `STAGING_SEED_PASSWORD` (a new password for the synthetic accounts, 12+ characters).
     `SUPABASE_JWT_SECRET` is needed only if the project still signs with the legacy HS256 secret. New projects use
     signing keys, which the Worker verifies through the project's JWKS.
   - `apps/site/.env.local`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_MANGA_PLATFORM=1`,
     `SUPABASE_PROJECT_REF`, `PRODUCTION_SUPABASE_PROJECT_REF`.
8. **Synthetic data**: `node scripts/staging/seed-synthetic.mjs` (dry run: checks the target, prints the plan), then
   `node scripts/staging/seed-synthetic.mjs --apply`. It creates two TCG players with matches, a reward card and a
   reward event (written as each player, through RLS), two manga readers (one with a complimentary grant) and an
   admin candidate. It is idempotent.
   - **Check staging matches production**, read-only: run `supabase/verify/schema_capture.sql` in staging's SQL
     editor and download the CSV. Then, locally:
     `node scripts/staging/capture.mjs compare supabase/staging/production-structure.json <staging capture.csv>`.
     It must print `Identical.` The manga tables are extra by design and not compared.
   - **Access checks** (after the admin promotion below, so the admin rows are filled in). Run each script, then
     download its CSV:
     - `supabase/verify/access_probe.sql` (reads): no `EXPOSED` rows;
     - `supabase/staging/access_matrix.sql` (writes, always rolled back): no `FAIL` or `CHECK` rows, and the three
       known PvP `FINDING` rows until `pvp_integrity.sql` is applied.
   - **The PvP integrity fix, staging only** (approved; applied 2026-11-29): run `supabase/proposed/pvp_integrity.sql`.
     The access matrix then has no `FINDING` rows (0 FINDING, 77 OK on 2026-11-29).
   - **The TCG read-only restriction, staging only** (approved 2026-11-29): run
     `supabase/proposed/tcg_tables_read_only_for_service_role.sql`. Then rerun the access matrix: the `server key`
     rows on TCG tables now read `blocked`, and everything else is unchanged. Rerun the seed too: it must still
     succeed, because it writes TCG rows as each player and only the manga grant with the server key. The browser
     tests below then run with the restriction in place.
   - **Admin → Subscribers cancellation date, staging only** (approved 2026-11-29; applied): run
     `supabase/proposed/admin_find_users_cancel_at.sql`. `admin_find_users` then also returns `cancel_at`.
9. Optional, for password-recovery tests on addresses other than your own: **Authentication → Emails → SMTP
   Settings** with Resend (`smtp.resend.com`, port 465, user `resend`, password a Resend API key, sender on a
   domain verified in Resend). Free.
10. Tell Claude "staging Supabase is configured". The rest is automated (next section).

### Running the stack and the browser tests (what Claude does next)

```bash
npx wrangler dev -c apps/edge/wrangler.jsonc --test-scheduled --ip 127.0.0.1 --port 8787 \
  --var PUBLIC_SITE_URL:http://127.0.0.1:5173                       # Worker; its email links go to the dev site
cd apps/site && npx vite --port 5173 --strictPort --host 127.0.0.1  # site; proxies /api and /media
stripe listen --events <production's list, docs/manga-platform.md> \
  --forward-to http://127.0.0.1:8787/api/stripe/webhook
```

- `stripe listen` (CLI 1.55) needs `--events`. Pass production's list, so staging sees exactly what production will.
  The `whsec_…` secret it prints (`stripe listen --print-secret` prints only that) goes in `apps/edge/.dev.vars` as
  `STRIPE_WEBHOOK_SECRET`; then restart the Worker.
- It runs on the CLI's own sandbox login (`stripe login`), **not** on the Worker's restricted key, which can't open a
  listener session (`stripecli_session_write`) and shouldn't be able to.
- Check the Worker's key first: `node scripts/stripe-check-key.mjs` (sandbox only; it never prints the key).
- On Windows, stopping `wrangler dev` can leave its `workerd` child running and still answering on :8787. Before a
  restart, check that nothing listens there.

Then the owner (once) signs in as `admin.candidate@example.com` (the seed password), makes it admin in the staging
SQL editor (`insert into public.app_admins (user_id, note) select id, 'staging admin' from auth.users where email =
'admin.candidate@example.com';`), sets its PIN at `/admin` (`admin.mjs` does this with the emailed setup code), and uploads two test chapters: chapter 1 free, chapter 2
premium. After that, the browser runs are
automatic: real Chrome (headless, over the DevTools protocol), desktop and phone-sized viewports, against the
real sandbox Checkout:
- registration, the verification email (dev outbox), sign-in, password recovery;
- free chapter, premium preview and lock, direct-URL and tampered-URL attempts on page images;
- monthly and annual checkout, a declined card, immediate access on return;
- renewals and plan changes (Stripe test clocks), cancellation, refund, expiry;
- the billing portal, and duplicate and out-of-order webhook redelivery (`stripe events resend`).

The suites are in [`scripts/e2e/`](../scripts/e2e/README.md): `node scripts/e2e/run-all.mjs`, then
`node scripts/e2e/reset-credentials.mjs` when testing ends. Every account they use registers through the site's sign-up
form. The latest acceptance run is [`staging-acceptance.md`](staging-acceptance.md).

**First results, 2026-11-29** (staging, Stripe sandbox only; scripts outside the repo then):

| Suite | Result | Notes |
|---|---|---|
| Email verification and account ownership | 42/43 | The FAIL is Confirm email ON (step 4). Fixed on the way: the site sent no session when confirming, so every confirmation was refused (401). |
| Admin: TOTP enrol and challenge, aal1 refused, two test chapters uploaded (before the PIN unlock) | 9/9 | |
| Reader, desktop and phone, checkout off and on | 41/41 | Free, preview and lock, grant, 9 tampered-URL attempts refused, no locked image ever requested, resume. |
| Checkout: monthly, annual on phone, declined card, gating, duplicate and forged webhooks | 21/21 | |
| Lifecycle on a test clock: renewal, plan change, portal cancel, refund, expiry, out-of-order | 14/15 | The refund FAILs: the key lacks Charges: Read (below); its two follow-up checks (access unchanged, Admin → Refunds) wait on it. Fixed on the way: a portal cancellation still read "Renews on". |

Owner actions from the run:
- **Stripe sandbox key** (`node scripts/stripe-check-key.mjs` reports 3 problems): grant **Charges: Read**, which
  refund and dispute webhooks need (until then they answer 500 and Stripe retries them), and set **Refunds** and
  **Payment Methods** to **None** (granted, unused). Then resend the lifecycle run's three refund events, or rerun it.
- **Supabase Auth**: Confirm email OFF (step 4) and the Site URL (step 5).

Not covered: real inbox delivery. The Worker uses the log mailer (dev outbox), and Supabase's built-in sender only
mails team addresses. Stripe Checkout showed prices in INR, from the testing machine's IP country (adaptive pricing);
the subscriptions record the USD prices.

"Phone-sized viewport" is Chrome's device emulation, not a real phone. Real-device checks need the site bound to
your LAN (`--host 0.0.0.0` plus a matching Supabase redirect URL) and your phone on the same Wi-Fi.

### Option (a), step by step (local Supabase, needs your go-ahead)

In WSL Ubuntu (Docker is already installed there, rootless, in `~/bin`):
1. Install the Supabase CLI from its official GitHub release, after checking the published `checksums.txt`.
2. `supabase init` in a scratch folder outside this repo, copy the migration into its `supabase/migrations/`, then
   `supabase start`. It prints a local API URL, an anon key and a service_role key. Those go into `.dev.vars` and
   `.env.local` as in step 7 above.
3. Auth email lands in the local Inbucket UI that `supabase start` prints.
4. `supabase stop` when done. Nothing leaves your machine.

## Hosted staging on workers.dev (later, needs approval)

`apps/edge/wrangler.jsonc` has an `env.staging` block (Worker `euphoria-manga-staging`, workers.dev only, no
routes). Deploying it needs:
- an **R2 subscription** (approval; usage stays inside the free tier);
- secrets set with `wrangler secret put … --env staging`, and `PUBLIC_SITE_URL` set to the workers.dev URL;
- **real email**: outside development the Worker refuses the log mailer, so staging sends through Resend or not at
  all. That keeps verification links out of Workers Logs.

Never run `wrangler deploy` (any environment) without approval.

## Staging must never

- point at the production Supabase project or the production bucket (the guards above refuse it);
- be the place a permission proposal is applied to production from: each one is approved separately for production,
  after its staging run, and only then becomes a migration;
- hold production data: no copied rows, no data restore from a production backup;
- hold a live Stripe key (the Worker refuses `sk_live_`/`rk_live_` unless `STRIPE_MODE=live`, and refuses test keys
  in production);
- enable Workers Cache, Supabase Pro or PITR on the staging org, or any paid add-on.
