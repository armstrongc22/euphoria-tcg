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

**First check for an existing preview project.** The verification workflows were built around a disposable
"feedback-preview" project. Supabase Free allows 2 active projects, so if that one still exists, reuse it as staging
instead of creating a third. Give it the TCG schema first (`unified-accounts.md`, "Staging"). Otherwise there are
two free options.

| | (a) Local Supabase (Docker in WSL) | (b) Free hosted staging project |
|---|---|---|
| Cost | $0 | $0 |
| Email | **All auth email captured locally** (Inbucket), so password recovery works for any test address | Built-in sender reaches only your own team address, 2/hour. Resend SMTP (free, needs a verified domain) for more testers. |
| Reset between runs | `supabase db reset` | Re-run SQL by hand |
| Setup | Supabase CLI plus Docker in WSL. **I tried to set this up in this session; downloading and running the Supabase CLI was blocked by the session's safety policy, so it needs your explicit go-ahead, or you run the steps yourself.** | About 15 minutes in the Supabase dashboard (below) |
| Real phones on your Wi-Fi | Possible (bind to the LAN) | Possible (bind to the LAN) |

Either way the Worker and site run locally, R2 is simulated, and Stripe is the sandbox. Option (b) is the fastest
path; (a) is the better test bench.

### Option (b), step by step (free hosted staging project)

1. **Supabase → New organization**, plan **Free**, name `EUPHORIA staging`. A separate org keeps staging off any
   future Pro bill (every extra project in a Pro org costs at least $10/month).
2. **New project** `euphoria-staging` in that org; pick the region nearest you; save the database password in your
   password manager.
3. **SQL editor**: set up the TCG schema and every migration in the order given in `unified-accounts.md`
   ("Staging"), ending with the manga migration. Each step is idempotent.
   Do **not** `supabase link` this repo to staging: the CLI's linked project is easy to confuse with production.
4. **Authentication → Sign In / Providers → Email**: keep **Confirm email OFF** (same as production, ENGINE_LOCK).
   The site's own verification email does the checking.
5. **Authentication → URL Configuration**: Site URL `http://localhost:5173`. Redirect URLs:
   `http://localhost:5173/account/update-password` and `http://127.0.0.1:5173/account/update-password`.
6. **Authentication → Multi-Factor**: TOTP enabled (the default). Admins **must** use it in every environment.
7. **Project Settings → API Keys / Data API**: copy the Project URL, the anon (publishable) key and the service_role
   (secret) key. Put them **only** in these git-ignored files, and never paste them into a chat:
   - `apps/edge/.dev.vars`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
     `SUPABASE_JWT_SECRET` is needed only if the project still signs with the legacy HS256 secret. New projects use
     signing keys, which the Worker verifies through the project's JWKS.
   - `apps/site/.env.local`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_MANGA_PLATFORM=1`.
8. Optional, for password-recovery tests on addresses other than your own: **Authentication → Emails → SMTP
   Settings** with Resend (`smtp.resend.com`, port 465, user `resend`, password a Resend API key, sender on a
   domain verified in Resend). Free.
9. Tell Claude "staging Supabase is configured". The rest is automated (next section).

### Running the stack and the browser tests (what Claude does next)

```bash
npm run edge:dev                                                    # Worker :8787, Miniflare R2, cron
cd apps/site && npx vite --port 5173 --strictPort --host 127.0.0.1  # site; proxies /api and /media
stripe listen --forward-to http://127.0.0.1:8787/api/stripe/webhook # prints whsec_…, goes in .dev.vars
```

Then the owner (once) signs up, becomes admin
(`insert into public.app_admins (user_id, note) values ('<your user id>', 'staging owner');`), enrols TOTP at
`/admin`, and uploads two test chapters: chapter 1 free, chapter 2 premium. After that, the browser runs are
automatic: real Chrome (headless, over the DevTools protocol), desktop and phone-sized viewports, against the
real sandbox Checkout:
- registration, the verification email (dev outbox), sign-in, password recovery;
- free chapter, premium preview and lock, direct-URL and tampered-URL attempts on page images;
- monthly and annual checkout, a declined card, immediate access on return;
- renewals and plan changes (Stripe test clocks), cancellation, refund, expiry;
- the billing portal, and duplicate and out-of-order webhook redelivery (`stripe events resend`).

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

- point at the production Supabase project or the production bucket;
- hold a live Stripe key (the Worker refuses `sk_live_`/`rk_live_` unless `STRIPE_MODE=live`, and refuses test keys
  in production);
- enable Workers Cache, Supabase Pro or PITR on the staging org, or any paid add-on.
