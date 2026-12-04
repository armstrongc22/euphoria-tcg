# Staging browser suites

End-to-end checks of the manga platform on **staging**: the real site (Vite dev server) → the real Worker
(`wrangler dev`, with its dev outbox for email) → the staging Supabase project and the Stripe **sandbox**. The browser
is headless Chrome driven over the DevTools protocol (`lib/cdp.mjs`), and nothing is installed.

They never run against production. `lib/env.mjs` refuses to start unless all of these hold:

- `apps/edge/.dev.vars` declares a staging ref that differs from `PRODUCTION_SUPABASE_PROJECT_REF`;
- `SUPABASE_URL` is that ref;
- the site and Worker are on `127.0.0.1` or `localhost`;
- every account in the project is on a reserved test domain.

`lib/stripe.mjs` also refuses unless the Stripe CLI is logged in to the sandbox named by `STRIPE_SANDBOX_ACCOUNT_ID`
and the Worker's key is a restricted `rk_test_` key. It never uses `--live`.

## Suites

| Suite | What it checks |
|---|---|
| `ownership.mjs` | Covers sign-up through `/account/signup` (desktop and phone), duplicate and invalid sign-ups, login, logout, the Worker's verification email (account-bound, one use, 24 h, hashed), squatting an unowned address and the owner's recovery, email change, password recovery, cross-account reads and writes, edited tokens, and `/admin` for readers. |
| `admin.mjs` | Covers the admin unlock (a password alone refused; the PIN, then the emailed code, unlock that one session) and two test chapters uploaded through the admin UI. |
| `reader.mjs` | Covers the free chapter, the premium preview and lock, and direct and tampered page-image URLs. It runs signed out, as a free reader and as a granted reader, on desktop and phone. |
| `checkout.mjs` | Covers checkout gating, monthly and annual Checkout with access on return, a declined card, cancel-back, and duplicate and forged webhooks. |
| `lifecycle.mjs` | Runs on a test clock: renewal, plan change, a portal cancellation (shown on the account page and in Admin → Subscribers), expiry and out-of-order redelivery. |
| `refunds.mjs` | Replays refund notifications that failed earlier, then runs partial and full refunds, a refund with cancellation, and the admin Overview. It needs `checkout.mjs`'s subscribers. |
| `run-all.mjs` | Runs everything in this order, or the suites you name. |
| `reset-credentials.mjs` | Run it when testing ends. See below. |

Every account a suite uses is registered through the site's sign-up form. Only the seed accounts
(`scripts/staging/seed-synthetic.mjs`) are made with the admin API.

## Running

Configure staging first (`docs/staging.md`). Then start three processes from the repo root:

```bash
npx wrangler dev -c apps/edge/wrangler.jsonc --test-scheduled --ip 127.0.0.1 --port 8787 \
  --var PUBLIC_SITE_URL:http://127.0.0.1:5173
(cd apps/site && npx vite --port 5173 --strictPort --host 127.0.0.1)
stripe listen --forward-to http://127.0.0.1:8787/api/stripe/webhook --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,customer.subscription.paused,customer.subscription.resumed,invoice.paid,invoice.payment_failed,invoice.payment_action_required,invoice.finalized,invoice.voided,invoice.marked_uncollectible,refund.created,refund.updated,refund.failed,charge.refund.updated,charge.dispute.created,charge.dispute.updated,charge.dispute.closed \
  > "$E2E_OUT/stripe.log" 2>&1
node scripts/e2e/run-all.mjs
```

That is production's event list, so staging sees exactly what production will.

Settings come from the environment, and all of them are optional:

| Variable | Default | Use |
|---|---|---|
| `E2E_OUT` | `<os tmp>/euphoria-e2e` | Screenshots, logs, run state and the staging admin's PIN. It is outside the repo. |
| `E2E_STRIPE_LOG` | `$E2E_OUT/stripe.log` | Where `stripe listen` writes. |
| `E2E_SITE` / `E2E_EDGE` | `http://127.0.0.1:5173` / `:8787` | These must stay local. |
| `E2E_CHROME` | the usual install path | Chrome's executable. |
| `E2E_DEV_VARS` | `apps/edge/.dev.vars` | Where the keys are read from. |

`apps/edge/.dev.vars` (git-ignored) also needs `STRIPE_SANDBOX_ACCOUNT_ID`. The Worker never reads it.

The admin suite sets a PIN for `admin.candidate@example.com` the first time it runs (through the emailed setup code,
read from the Worker's dev outbox), and keeps it in `$E2E_OUT/.admin_pin`. Later runs unlock with that PIN and a new
emailed code. The Worker allows one code a minute per admin, so suites that sign the admin in back to back wait.
That account must already be an admin; it is made one by hand, as in `docs/staging.md`.

## When testing ends

```bash
node scripts/e2e/reset-credentials.mjs
```

It never prints a credential. It does five things:

- rotates `STAGING_SEED_PASSWORD` in `.dev.vars` and sets the new value on the seed accounts;
- gives every per-run account a random password that is stored nowhere;
- deletes the staging admin's PIN, codes and unlocked sessions, and the local copy of the PIN (plus any old TOTP factor);
- checks that old sessions can't be refreshed;
- deletes `$E2E_OUT/state`.

Afterwards, delete `$E2E_OUT` if you don't need the screenshots.

## Known limits

- With Supabase "Confirm email" off, as in production, Supabase never checks the mailbox. The Worker's verification
  email is the ownership gate; `ownership.mjs` and `docs/email-delivery.md` explain this.
- Refund webhooks need the Worker's key to have **Charges and Refunds: Read**. Without it they fail with a 500 and
  Stripe retries them.
- Supabase's built-in mailer only delivers to the project team's addresses. The suites read recovery links from the
  admin API and the Worker's verification links from the dev outbox, so no real inbox is involved. Before launch, test
  real delivery by hand (`docs/email-delivery.md`).
