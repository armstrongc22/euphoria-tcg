# One EUPHORIA account: Supabase audit and architecture

Audit date: 2026-11-29. Sources: the repo (migrations, the READMEs that document the hand-made tables,
workflows, client code). **No remote database was queried or changed**, and no credential was read. What only the
Supabase dashboard can show is marked *needs confirming* and is covered by the read-only
[`supabase/verify/manga_preflight.sql`](../supabase/verify/manga_preflight.sql).

**Status, 2026-11-29:**
- **The owner approved this architecture.** `auth.users` is the shared identity across every vertical. Each product
  keeps its own tables. Billing and entitlements are shared.
- **The preflight ran on production and passed:**
  - no `STOP` rows and no trigger on `auth.users`;
  - RLS on for all nine TCG and site tables;
  - migration history present;
  - manga not applied yet.
- **Its fingerprints showed four TCG tables differ from their documentation.** The schema capture (same day)
  explains all four, and none exposes data across accounts. Staging's baseline is now generated from production and
  proved identical (`production-schema.md`).
- **Access tested as every kind of caller** (anon, a new account, an unrelated player, a manga admin unlocked and
  locked, the server key): no one reads another account's rows. There is one write-side gap, in PvP (SR-8 in
  `security-roadmap.md`).

Follow-ups:
- the schema: [`production-schema.md`](production-schema.md);
- backup and recovery: [`backup-recovery.md`](backup-recovery.md);
- staging, separate credentials and the production guards: [`staging.md`](staging.md);
- the service key and the TCG reward issue: [`security-roadmap.md`](security-roadmap.md).

## Summary

- There is **one Supabase project**. The repo calls it "the beta project", but it is **production**:
  - every push to `master` builds the live site and the TCG beta against it;
  - merges apply migrations to it;
  - real players' data lives there.
- **The TCG and the manga already share one sign-in.** Both use the same client factory, the same build variables
  and the same origin (`euphoriauniverse.com` and `/beta/`). A session started in either is the session in both. No
  account linking, data copy or second auth system is needed.
- **The manga migration is additive.** It creates 21 tables, 16 named indexes and 21 functions, all with new names.
  It alters no existing object, puts no trigger on `auth.users`, and changes no extension, schema or default
  privilege. A local test proves every TCG table, policy, grant and row comes through unchanged.
- **One real risk:** objects made by hand in the dashboard aren't in the repo. A same-named table would be kept
  silently, and a same-named function (for example `is_admin`) replaced silently. The preflight script finds these
  before anything is applied.
- **Staging:** testing must not happen on production. The old feedback-preview project is inactive and set aside
  (owner, 2026-11-29), so staging is a new free project in its own organisation (`staging.md`).

## Findings

### 1. Configuration and environment

| Evidence | Meaning |
|---|---|
| `.github/workflows/deploy-cloudflare.yml` inlines `vars.VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` into both the site and the beta on every push to `master` | The live site and the live beta use this project |
| `.github/workflows/supabase-migrations.yml` runs `supabase db push` on merges that touch `supabase/migrations/**` | Merging the manga branch applies the migration to production |
| The preview workflows keep its ref in `PRODUCTION_SUPABASE_PROJECT_REF` and refuse to run against it | The repo already treats it as production |
| `ENGINE_LOCK.md` §4 protects the auth, reward and match-record contract | Real player data with a frozen contract |
| `supabase/config.toml` holds only `project_id = "euphoria-tcg"` | No credentials in the repo (correct) |
| No local env file points at any Supabase project, and `apps/edge/.dev.vars` has no Supabase URL | Local development can't write to production. The TCG runs on its localStorage fallback |
| `scripts/verify-feedback-preview/README.md` and the `feedback-preview` GitHub Environment | A disposable non-production project was set up for verification. *Needs confirming:* whether it still exists, and in which organisation |

**Classification: production.** There is no development or staging project in the repo's configuration.

### 2. Schema and migrations

| Origin | Objects |
|---|---|
| Hand-made in the SQL editor, documented in `apps/web/README.md` and `apps/site/README.md`, not in migrations | `profiles`, `match_history`, `owned_cards`, `reward_events`, `active_decks`, `interest_signups` |
| `20260702120000_pvp_schema.sql` | `pvp_rooms`, `pvp_matches`, `touch_updated_at()`, `join_pvp_room()` |
| `20260720121000_feedback_reports.sql` | `feedback_reports` |
| `20260801153000_join_pvp_room_grants.sql` | grants on `join_pvp_room` |
| `20261126170000_manga_platform.sql` (not applied anywhere) | 21 tables, 16 named indexes, 21 functions (lists in the preflight) |

Overlap check against everything the repo knows:
- **No shared names.** The PvP helper is `touch_updated_at`; the manga one is `manga_touch_updated_at`.
- The manga migration needs only Postgres's built-in `gen_random_uuid`.
- **Unknown:** anything created by hand and never written down. The generic manga names (`subscriptions`,
  `site_settings`, `analytics_events`, `app_admins`, `access_grants`, `is_admin`, `admin_metrics`) are the likeliest
  to clash. So are index names, which share one namespace across the schema.

### 3. Authentication

- **Supabase Auth, email and password.** "Confirm email" is OFF (ENGINE_LOCK). Browsers use only the anon key.
- **One client for both products.** The TCG and the site both create their client through
  `@euphoria/core/supabase-client`: a persisted localStorage session under Supabase's default key.
  - Same origin in production means the same stored session.
  - Signing in or out on one signs in or out on both.
  - Passwords are shared.
  - Locally, the two dev servers run on different ports, so they don't share a session. Test single sign-on on a
    combined build (§ "Staging" below).
- **What the manga adds**, without changing TCG behaviour:
  - Its own email verification: confirmation is off project-wide, so ownership must be proven before checkout and
    before claiming an emailed grant.
  - A password-reset page.
  - The admin unlock, for admins only: a 7-digit PIN, then a code emailed to the admin mailbox.
  - The Worker verifies the same project's JWTs, through JWKS or the HS256 secret.
- **Existing emails at sign-up.** A TCG player who tries to sign up for the manga is told "An account with that email
  already exists. Sign in instead", with a hint that it's their TCG account (`Signup.tsx`). A manga-only reader who
  opens the TCG gets the normal first-time faction choice: `profiles` is read with `maybeSingle`, so a missing row
  means a new player.

### 4. Profiles and account identifiers

- **The account id everywhere is `auth.users.id` (uuid).**
  - TCG: `profiles.id`, and `user_id` on every TCG table.
  - Manga: `user_id` on its tables, Stripe customer `metadata.user_id`, and the Checkout `client_reference_id`.
- **`profiles` is in practice the TCG player profile** (faction). **`reader_accounts` is the manga reader profile**
  (reading preferences, verified email). Neither depends on the other.
- **`profiles.email` is written by the browser and never verified.** Nothing in the manga trusts it. Access decisions
  use `reader_accounts.verified_email`, which only the Worker writes after a verified link.

### 5. Card inventories and ownership

- **Inventory tables:** `owned_cards` (one row per reward card), `reward_events` (the offer and the choice),
  `active_decks` (one per faction), `match_history`. All are own-row RLS. The manga never reads or writes them.
- **The Worker's `service_role` key bypasses RLS on every table in the project**, TCG tables included. Its code
  references only manga and billing tables (checked: no TCG table name appears in `apps/edge/src`). Keep that key
  in the Worker's secrets only.
- **Pre-existing, unchanged (ENGINE_LOCK):** rewards are granted from the browser. The `owned_cards` insert policy
  only checks `auth.uid() = user_id`, so a player can give themselves any card through the API.
  - That is harmless while cards carry no value.
  - It must be fixed the day a card is tied to money or Premium, for example a Premium-exclusive card, by granting
    through a server-side function.
  - Don't build such a perk until then.

### 6. Row-level security

| Area | Policies |
|---|---|
| TCG | `profiles` select/insert/update own; `match_history`, `owned_cards`, `reward_events` select/insert/delete own; `active_decks` all four own; `feedback_reports` insert only; PvP rows visible to participants |
| Manga | Revoke-then-grant on every object; server-only tables (Stripe mirror, tokens, ledger) have no client grants; page rows are admin-only; admin is `app_admins` plus a session unlocked by the PIN and an emailed code |
| Across them | A manga admin gets **no** access to other players' TCG rows: `is_admin()` appears in no TCG policy (tested) |

### 7. Shared limits and account deletion

- **Shared quotas.** Monthly active users, database size and the auth email rate are shared by both products.
  Manga data is small, because page images live in R2.
- **Custom SMTP (Resend) changes no TCG behaviour.** The TCG sends no auth email today, because confirmation is off.
- **Deleting an account in the dashboard** cascades through both products' rows. Invoices, refunds and disputes keep
  their records, with `user_id` cleared. Neither product has in-app deletion.
- **Procedure:** cancel the reader's Stripe subscription before deleting their account. Otherwise Stripe keeps
  billing a deleted account.

## Recommended architecture

**One project, one identity, one layer per product.**

```
auth.users (one EUPHORIA account: email, password, sessions)
 ├─ account level, shared by every product
 │    billing_customers, subscriptions, billing_* (one Stripe customer per account)
 │    access_grants, has_premium_access()          (entitlements)
 │    app_admins, is_admin()                       (staff, PIN + emailed code)
 │    reader_accounts.verified_email               (verified address, see note)
 ├─ TCG      profiles, owned_cards, reward_events, active_decks, match_history, pvp_*, feedback_reports
 ├─ Manga    manga_*, media_assets, reader_accounts (preferences), analytics_events
 └─ RPG / future products: their own prefixed tables (rpg_*), keyed by user_id
```

Rules for the products that come later:
1. **Never a second auth system or a second project for production users.** New products sign in through
   `@euphoria/core/supabase-client` on the same origin, and inherit the session.
2. **Each product owns its tables.** Prefix them by product. Key them by `user_id → auth.users(id)`, with own-row
   RLS. Never alter another product's tables (the ENGINE_LOCK rule, generalised).
3. **Entitlements and billing are account-level.** Add new paid products as new prices on the same Stripe customer,
   and new entitlement checks next to `has_premium_access`, not as flags on `profiles`.
4. **Verified email.** It lives in `reader_accounts` today. If a second product needs it, move it to an
   account-level table in a planned migration; don't duplicate it.
5. **One account page.** The site's `/account` (verification, password reset, billing) serves every product. The
   TCG can link to it.

Not now (no need yet): renaming or merging `profiles`, a shared display-name or avatar profile, migrating TCG data,
RPG tables, or server-side reward grants.

### How existing TCG players get Premium

The account they already have is used directly:
- **Launch:** the migration lands on the same project, so every TCG player is already a manga reader. A player
  signed in to the beta is already signed in at `/manga`.
- **Free chapters:** they need nothing.
- **Premium:** one click to verify their email, then checkout. Any grant made for their address (founding member,
  Substack, comp) attaches when they verify.

Tested in `packages/core/test/unified-account.test.ts`:
- the TCG schema as documented, with a seeded player;
- the manga migration applied on top;
- the TCG schema, policies, grants and rows are all unchanged;
- own-row rules still work for the player;
- the same account holds Premium;
- an admin sees no TCG data;
- deleting an account removes its rows in both products.

## Staging

- **Never test on the production project.** Test sign-ups would become real accounts, admin rows and sandbox
  Stripe rows would mix with live data, and TCG players share the project.
- **A new free project, in its own organisation** (`staging.md`, option b), or local Supabase (option a), which
  takes no slot. The inactive feedback-preview project is set aside. Supabase Free counts active projects (2), so
  production plus staging fit.
- **January cost trap:** a staging project in the same organisation as production becomes billable compute (about
  $10/month) once that organisation moves to Pro. Hence the separate free organisation.
- **Staging needs the TCG schema too,** for cross-product tests. In the staging SQL editor, in order:
  1. `supabase/staging/tcg_baseline.sql` (the hand-made tables, generated from production's capture; it refuses any
     project that already has them or has accounts);
  2. the four files in `supabase/migrations/`, oldest first;
  3. synthetic data: `node scripts/staging/seed-synthetic.mjs --apply`.

  The local test uses the same order, and proves the result identical to production's capture. A schema-only
  restore of production (`backup-recovery.md`) is a second, independent route to the same structure.
- **Separate credentials, synthetic data, and guards** that stop development and staging from reaching production:
  `staging.md`.

- **Testing single sign-on** needs one origin. Build the site and the beta into one folder (`npm run site:build`,
  then `VITE_BASE=/beta/ WEB_OUT_DIR=apps/site/dist/beta npm run web:build`) and serve that folder, for example with
  `npx vite preview` in `apps/site`, with both built against the staging project.

## Before anything touches the remote database (owner)

1. **Projects and organisations** (Supabase dashboard): the owner is confirming which exist. Names only, no keys.
2. ~~Run the preflight on production.~~ **Done 2026-11-29: passed.** Keep that CSV as the "before" baseline. It is
   git-ignored in `supabase/verify/`.
3. ~~Run the schema capture on production.~~ **Done 2026-11-29.** No `REVIEW` rows; its TCG part is committed as
   `supabase/staging/production-structure.json`. **Next, read-only:** `supabase/verify/access_probe.sql`.
4. **Take a backup now,** and run the isolated restore test. Free has none (`backup-recovery.md`).
5. **Staging:** a free project in its own organisation (`staging.md`, steps 1 to 10).
6. **At launch,** follow `JANUARY_LAUNCH_CHECKLIST.md` §6. It includes the backup, the capture and running the
   preflight again after the merge: the TCG fingerprint rows must match the saved output.
7. **Server permissions** (`security-roadmap.md`, SR-2):
   - the read-only grants for `service_role` on TCG tables are approved **for staging only** (2026-11-29);
   - production needs a separate approval after the staging run;
   - the long-term design gives each product its own database role (`manga_worker`, `tcg_rewards`).
