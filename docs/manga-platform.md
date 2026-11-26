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
- **Admin** = a row in `app_admins` (granted only by SQL) **plus** an
  MFA-verified (aal2) session, checked by Postgres and re-checked by the Worker.
- **Payments**: Stripe Checkout and Customer Portal. Webhooks are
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
production.

### 1. Free staging Supabase project (one-time)

1. Create a **new free organization** in Supabase (keeps it off any future Pro bill), then a project, e.g. `euphoria-staging`.
2. SQL editor: create stand-ins for the beta's tables only if you need them, then paste and run `supabase/migrations/20261126170000_manga_platform.sql`.
   Do **not** run `supabase link`/`db push` from this repo for staging: the CLI's linked project is easy to confuse with production.
3. Authentication → MFA: TOTP is on by default. Authentication → URL configuration: site URL `http://localhost:5173`, add redirect `http://localhost:5173/account/update-password`.
4. Make yourself admin after signing up locally:
   `insert into public.app_admins (user_id) values ('<your staging user id>');`

### 2. Stripe sandbox (one-time)

1. In a Stripe sandbox (test mode), create product "EUPHORIA Premium" with a $4.99/month price; note the `price_…` id.
2. Install the free Stripe CLI and run `stripe listen --forward-to http://127.0.0.1:8787/api/stripe/webhook`; it prints a `whsec_…`.

### 3. Configure and run

```bash
cp apps/edge/.dev.vars.example apps/edge/.dev.vars   # then fill in staging + sk_test_ values
# apps/site/.env.local (git-ignored):
#   VITE_SUPABASE_URL=<staging url>
#   VITE_SUPABASE_ANON_KEY=<staging anon key>
#   VITE_MANGA_PLATFORM=1
#   VITE_SUPPORT_EMAIL=<temporary support address>

npm run edge:dev      # Worker on http://127.0.0.1:8787 (R2 + cron simulated locally)
npm run site:dev      # site on http://localhost:5173, proxies /api and /media to the Worker
```

- **Email** is captured, not sent: watch the `edge:dev` terminal or open
  `http://localhost:5173/api/dev/outbox` for verification links.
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
