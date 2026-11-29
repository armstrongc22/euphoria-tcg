# Staging acceptance report

**Date:** 2026-11-29 · **Branch:** `feat/manga-platform`, local commits only · **Environment:** the free staging
Supabase project (synthetic accounts only), the Stripe sandbox, the Worker under `wrangler dev`, and the site on
Vite. Production was not contacted. Nothing was pushed, merged or deployed, and nothing paid was activated.

**Verdict: not yet accepted.** Everything that could run passed, refunds included. One owner setting has not reached
staging (Confirm email), and it blocks the final runs of three suites (see "Blocked" below). Rerun `node scripts/e2e/run-all.mjs` once both are
corrected; acceptance is all suites passing.

## Results

| # | Request | Status | Evidence |
|---|---|---|---|
| 1 | Re-verify the restricted Stripe key | **Partly fixed.** Charges can now be read, which is what the refund webhooks needed. But the key now has Charges **Write**, and it still grants Refunds (create) and Payment Methods (read). The Worker needs none of these: it issues no refunds, changes no charges and reads no payment methods. | `node scripts/stripe-check-key.mjs`: 3 problems (over-granted only) |
| 2 | Replay the three refund events; full and partial refunds | **Done, 11/11.** The three events replayed and processed; they describe one refund, recorded once. A partial refund ($1.00 of $4.99) is recorded and keeps access. A full refund of the annual charge without cancelling keeps access, and the subscription stays active. Refunding the rest of the monthly charge and cancelling in Stripe ends access at once (premium pages lock). Admin → Overview shows $95.89 of refunds, the exact sum. | `refunds.mjs`; `stripe_events`: 0 unprocessed |
| 3 | Real registration through the website | **Blocked:** staging still has **Confirm email ON**. With it on, Supabase refuses to sign up reserved test addresses ("That email address can't be used"). `scripts/e2e/ownership.mjs` covers registration, login, ownership, recovery and unauthorized access, all through `/account/signup`; it stops at once while the setting is wrong. | Staging `mailer_autoconfirm=false` |
| 4 | Admin → Subscribers cancellation status (staging only) | **Done.** `admin_find_users` returns `cancel_at`, and the page shows "Ends <date>". Applied to staging only; checked by 3 unit tests, plus `lifecycle.mjs` (blocked like 3, because it signs up through the site). | `69788d8` |
| 5 | Full browser suite rerun | **Partial.** Isolation 16/16, admin 9/9, reader 41/41 and refunds 11/11 pass from the repo copies. Ownership, checkout and lifecycle wait on 3. Refunds used the newest active sandbox subscribers from the earlier checkout run; it uses `checkout.mjs`'s own when that has run. | `scripts/e2e/run-all.mjs` |
| 6 | Reusable browser scripts in the repo, credentials reset | **Done.** `scripts/e2e/`: no keys, passwords, TOTP secrets, account ids or machine paths. Every account a suite uses is created through the site's sign-up form. `reset-credentials.mjs` rotates every test credential. | `scripts/e2e/README.md` |
| 7 | Email ownership with Confirm email off; real inbox delivery | **Documented.** The Worker's verification email is the ownership gate: hashed, account-bound, 24 h, single use, rate-limited, and it follows the address. The squatting, recovery and email-change measurements wait on 3. The delivery setup and the pre-launch inbox test are written up. | `docs/email-delivery.md` |
| 8 | Staging and production isolation | **Confirmed** (16/16). The keys, site, Worker and MCP are all on staging; production's ref appears only where the guards need it to refuse it. There's no CLI link, no project in `wrangler.jsonc` or CI, and no staging SQL or prepared fix in `supabase/migrations`. Every staging SQL file refuses real accounts. Staging holds only synthetic accounts and no live-mode data. | `scripts/e2e/isolation.mjs` |
| 9 | PvP integrity and server permissions ready for production | **Prepared, not applied.** Production versions and rollbacks of all three fixes are in `supabase/proposed/production/`, and 13 tests are added. The procedure (approval, versioning, CI apply, verification, CI and emergency rollback) is written up. | `docs/production-fixes.md`, `production-fixes.test.ts` |
| 10 | Acceptance report and January checklist | This file, and `JANUARY_LAUNCH_CHECKLIST.md` §17. | |

Unit tests: 942 across `packages/core`, `apps/site` and `apps/edge`. 941 passed in the full run; the one failure,
`target.test.ts`, timed out under load (71 s) and passes alone (17/17). Typecheck is clean.

## Blocked: what you need to do

1. **Stripe sandbox key `euphoria-edge-dev`** (not blocking; least privilege): Dashboard → Developers → API keys →
   that key → Edit.
   - Charges and Refunds: **Read**, not Write.
   - Refunds and Payment Methods: **None**.

   Then `node scripts/stripe-check-key.mjs` should report no problems. The live key needs the same list.
2. **Staging Supabase Auth** (the staging project, not production):
   - Authentication → Sign In / Providers → Email → **Confirm email OFF**.
   - Authentication → URL Configuration → Site URL **`http://localhost:5173`**. It is still `http://localhost:3000`.

   Neither change reached staging. If they were made on another project, check that production's settings are
   unchanged: Confirm email OFF, and the production Site URL.

## Refund policy as built

A refund is recorded (`billing_refunds`, net revenue in Admin → Overview) and never changes access by itself. Access
follows the subscription and grants: a partial or full refund without cancelling leaves the reader subscribed, and
cancelling in Stripe ends access at once. The public refund text is still "[refund policy to be confirmed]". The legal
review must word it to match this, or the behaviour must change before launch (checklist §17, step 3).

## Findings carried to the January checklist

- Supabase's sign-up still says when an address already exists. That is unchanged from production, while login and
  reset are neutral.
- After an owner recovers a squatted address, the squatter's last access token stays valid for up to an hour, on an
  unverified account. Keep JWT expiry at one hour or less.
- A `whsec_` value from the CLI's local `stripe listen` was printed once to this session's tool output. It signs only
  sandbox events forwarded to the local Worker on 127.0.0.1, and it isn't in any file. To rotate it, run
  `stripe login` again, then update `STRIPE_WEBHOOK_SECRET` in `apps/edge/.dev.vars`.
- The CLI's listener session expired once during the run ("expired OAuth token") and restarted cleanly. Restart it
  before a long run.
