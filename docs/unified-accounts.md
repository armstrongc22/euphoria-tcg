# One EUPHORIA account: Supabase audit and architecture

Audit date: 2026-11-29. Sources: the repo (migrations, the READMEs that document the hand-made tables,
workflows, client code). **No remote database was queried or changed**, and no credential was read. What only the
Supabase dashboard can show is marked *needs confirming* and is covered by the read-only
[`supabase/verify/manga_preflight.sql`](../supabase/verify/manga_preflight.sql).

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
- **Staging:** testing must not happen on production. A second project may already exist: the disposable
  "feedback-preview" project the verification workflows were built for. On the Free plan (2 active projects) it
  should be **reused, not joined by a third**.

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
  - TOTP MFA, for admins only.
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
| Manga | Revoke-then-grant on every object; server-only tables (Stripe mirror, tokens, ledger) have no client grants; page rows are admin-only; admin is `app_admins` plus an aal2 (MFA) session |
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
auth.users (one EUPHORIA account: email, password, sessions, MFA)
 ├─ account level, shared by every product
 │    billing_customers, subscriptions, billing_* (one Stripe customer per account)
 │    access_grants, has_premium_access()          (entitlements)
 │    app_admins, is_admin()                       (staff, MFA required)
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

- **Never test on the production project.** Test sign-ups become real accounts, admin rows and sandbox Stripe rows
  would mix with live data, and TCG players share it.
- **Is a new free project necessary? Probably not.**
  - Supabase Free allows 2 active free projects.
  - If the feedback-preview project still exists, production plus preview already fill both slots. Reuse the
    preview project as the manga staging project: it was created as disposable and non-production.
  - If it doesn't exist, create one free project (`docs/staging.md`, option b), or use local Supabase (option a),
    which takes no slot.
- **January cost trap:** a staging project in the same organisation as production becomes billable compute (about
  $10/month) once that organisation moves to Pro. Before the upgrade, transfer it to a separate free organisation.
- **Staging needs the TCG schema too,** for cross-product tests. In the staging SQL editor, run in order:
  1. the `profiles` block below;
  2. the five SQL blocks in `apps/web/README.md`;
  3. the `interest_signups` block in `apps/site/README.md`;
  4. the four files in `supabase/migrations/`, oldest first;
  5. `supabase/verify/manga_preflight.sql`.

  This is the same order the local test uses.

```sql
-- profiles, as documented in apps/web/README.md (columns) with its own-row policies
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  selected_faction text,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
alter table public.profiles enable row level security;
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles for select using (auth.uid() = id);
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);
```

- **Testing single sign-on** needs one origin. Build the site and the beta into one folder (`npm run site:build`,
  then `VITE_BASE=/beta/ WEB_OUT_DIR=apps/site/dist/beta npm run web:build`) and serve that folder, for example with
  `npx vite preview` in `apps/site`, with both built against the staging project.

## Before anything touches the remote database (owner)

1. **Projects and organisations** (Supabase dashboard). Note which project is production (the URL in the GitHub
   variable `VITE_SUPABASE_URL`), whether the feedback-preview project still exists, and which organisation each one
   is in. Project names are enough; no keys.
2. **Run the preflight on production.** Paste `supabase/verify/manga_preflight.sql` into the production SQL editor
   (it is read-only) and save the output. It contains object names and two counts, no keys or personal data.
   Expected:
   - no `STOP` rows;
   - `RLS on` for every TCG table;
   - step 7 "not applied yet".

   Any `STOP` row means the migration needs adjusting before the merge.
3. **Choose staging:** reuse the preview project, create a free one, or allow local Supabase. Then set it up as
   above.
4. **At launch,** follow `JANUARY_LAUNCH_CHECKLIST.md` §6. It includes running the preflight again after the merge:
   the TCG fingerprint rows must match the saved output.
5. **Before the Pro upgrade,** move any staging or preview project out of the production organisation.
