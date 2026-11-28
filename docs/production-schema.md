# The production TCG schema

What the shared production Supabase project holds outside the manga platform, as far as can be known without querying
it. Sources:
- `apps/web/README.md` and `apps/site/README.md` for the tables made by hand;
- the migrations in `supabase/migrations/`;
- the **read-only preflight run on production on 2026-11-29**, whose fingerprints compare production byte for byte
  with that documentation.

The exact structure of the four tables that differ comes from `supabase/verify/schema_capture.sql` once the owner
runs it (bottom of this page).

## Fingerprint comparison (production vs documentation, 2026-11-29)

Each fingerprint is a hash. For columns it covers names, types, nullability and order. For policies it covers
names, commands and the full `using` and `with check` expressions. For grants it covers every role's privileges.
"Same" means production is identical to what the repo documents. Locally, the documented schema is built on a real
Postgres (`packages/core/test/unified-account.test.ts`) and run through the same query.

| Table | Made by | RLS | Policies (production) | Columns | Policies | Grants |
|---|---|---|---|---|---|---|
| `active_decks` | hand (README) | on | 4 | same | same | same |
| `feedback_reports` | migration `20260720121000` | on | 1 | same | same | same |
| `interest_signups` | hand (site README) | on | 1 | same | same | same |
| `match_history` | hand (README) | on | **5** (documented: 3) | same | **differs** | same |
| `owned_cards` | hand (README) | on | 3 | **differs** | same | same |
| `profiles` | hand (README column table, no SQL) | on | 3 | **differs** | **differs** | same |
| `pvp_matches` | migration `20260702120000` | on | 3 | same | same | same |
| `pvp_rooms` | migration `20260702120000` | on | 3 | same | same | same |
| `reward_events` | hand (README) | on | 3 | **differs** | same | same |

What that settles:
- Every TCG and site table has RLS on. No hand-made trigger runs on `auth.users`, and no hand-made object uses a manga
  name.
- **Grants are Supabase's defaults on all eight non-feedback tables.** `anon`, `authenticated` and `service_role`
  hold every table privilege, so RLS is the only barrier between players. That is how Supabase projects work, and
  every policy checks `auth.uid()`. It is also why the service-key proposal below revokes privileges rather than
  relying on RLS. `feedback_reports` has the narrower grants of its migration.
- `owned_cards` and `reward_events` have the documented **policies** but different **columns**. One likely cause is
  columns added later in place (the README itself adds `milestone` and `tier` that way). Simple reorderings were
  checked and don't explain the hashes, so the capture has to show the real columns.
- **`match_history` has two policies the documentation doesn't know.** Policies are permissive and add up. If one
  of the extras is broad, for example `using (true)` on select, every player's match history is readable by
  everyone. If one is an update policy, players can edit their results. Neither changes the manga, but both matter
  for the TCG (see `security-roadmap.md`, SR-1).
- **`profiles` was never written down as SQL**: its real policies and columns are unknown. If its select policy is
  broader than "own row", e-mail addresses in `profiles.email` are exposed. The capture answers this. Check it first.

## Documented structure

The full SQL is in `supabase/staging/tcg_baseline.sql` (hand-made tables) and the migrations (PvP, feedback). In
summary:

| Table | Columns (documented) | Policies (documented) | Indexes and keys |
|---|---|---|---|
| `profiles` | `id` → `auth.users` (cascade), `email`, `selected_faction`, `created_at`, `updated_at` | own row: select, insert, update | primary key `id` |
| `match_history` | `id`, `user_id` → `auth.users` (cascade), factions, `winner`, `result` (win/loss/draw), `turns`, six stat counters, `created_at` | own row: select, insert, delete | `(user_id, created_at desc)` |
| `owned_cards` | `id`, `user_id` (cascade), `card_slug`, `card_name`, `faction`, `card_type` (Warrior/Attack/Item/Weapon), `source` default `reward`, `created_at` | own row: select, insert, delete | `(user_id, created_at desc)` |
| `reward_events` | `id`, `user_id` (cascade), `player_faction`, `chosen_slug`, `option_slugs[]`, `milestone`, `tier`, `created_at` | own row: select, insert, delete | `(user_id, created_at desc)` |
| `active_decks` | `id`, `user_id` (cascade), `faction`, `cards` jsonb, `created_at`, `updated_at` | own row: select, insert, update, delete | unique `(user_id, faction)` |
| `interest_signups` | `id`, `email`, `source`, `interests[]`, `consent`, `referrer`, `user_agent`, `created_at` | insert only, for `anon` and `authenticated`, consented and well-formed | unique `lower(email)` |
| `pvp_rooms`, `pvp_matches` | see `20260702120000_pvp_schema.sql` | 3 each | Realtime: both are added to the `supabase_realtime` publication (PvP listens with `postgres_changes`) |
| `feedback_reports` | see `20260720121000_feedback_reports.sql` | 1 | narrower grants |

| Functions and triggers | |
|---|---|
| `touch_updated_at()` and triggers `pvp_rooms_touch`, `pvp_matches_touch` | PvP migration |
| `join_pvp_room(text)`, SECURITY DEFINER | PvP migration; execute only for `authenticated` (grants migration `20260801153000`) |
| Triggers on `auth.users` | none (preflight step 4) |
| Hand-made functions | none with a manga name. Any others appear in step 11 of the capture. |

Auth settings live in the dashboard, not the database: **Confirm email is OFF** (ENGINE_LOCK). Record the Site URL,
redirect URLs, enabled providers, MFA, JWT expiry, rate limits and SMTP by hand before the backup
(`backup-recovery.md`).

## Closing the gap (owner, read-only, about 2 minutes)

1. Production SQL editor → paste `supabase/verify/schema_capture.sql` → **Run**. Step 0 must say `on`.
2. Look at every row whose verdict is `REVIEW`: it contains something that looks like an e-mail address or a key.
   Blank anything private.
3. **Download CSV** into `supabase/verify/` (git-ignored), and tell Claude.

With that file, Claude:
- updates `supabase/staging/tcg_baseline.sql` so staging matches production;
- adds the real policies to this page;
- reports at once if `profiles` or `match_history` exposes anything;
- checks the result objectively: staging's preflight fingerprints must equal production's.

The schema-only file from the backup (`backup-recovery.md`) is the other way to the same exact structure.
