# Production fixes waiting for approval

Three database changes are built, tested on Postgres and applied to **staging only**. Each one needs the owner's
explicit approval before it goes anywhere near production. None of them is in `supabase/migrations`, so merging the
branch to master can't apply them. Pushing to master runs `supabase db push` against production
(`.github/workflows/supabase-migrations.yml`).

| | Fix | What changes | Staging | Production files (`supabase/proposed/production/`) | Runs after |
|---|---|---|---|---|---|
| 1 | **PvP integrity** (SR-8, ENGINE_LOCK) | **Rooms:** new rooms start with no opponent, and `join_pvp_room` still seats one. **Matches:** `pvp_matches_insert` checks the match against its room. **Guard:** a trigger stops direct client updates from changing who is in a room or match; the seated opponent can still leave. | Applied 2026-11-29. Access matrix: 0 FINDING. | `pvp_integrity.sql`, `pvp_integrity_down.sql` | `20260801153000_join_pvp_room_grants` (already in production) |
| 2 | **TCG tables read-only for server keys** (SR-2 a) | `service_role` loses insert, update, delete, truncate, references and trigger on the nine TCG and site tables. Every `sb_secret_` key and the legacy service key resolve to that role. It keeps `select`. | Applied 2026-11-29. | `tcg_tables_read_only_for_service_role.sql`, `…_down.sql` | `20260801153000` |
| 3 | **Admin → Subscribers shows portal cancellations** | `admin_find_users()` also returns `cancel_at`, so the page says "Ends <date>" for a subscription cancelled in the billing portal. | Applied 2026-11-29. Admin page checked in `scripts/e2e/lifecycle.mjs`. | `admin_find_users_cancel_at.sql`, `…_down.sql` | `20261126170000_manga_platform` (**not yet in production**; it creates the function) |

The staging versions (`supabase/proposed/*.sql`) carry a guard that refuses any project with a real account. The
production versions drop that guard and add a precondition instead: the objects they change must exist.
`packages/core/test/production-fixes.test.ts` proves six things for each fix, on Postgres (PGlite):

- the production file leaves exactly the same policies, triggers, functions and grants as the staging file;
- it applies on a project that has real accounts, where the staging file refuses;
- it refuses a project without the objects it changes;
- the rollback refuses to run without its confirmation setting;
- the rollback restores the original definitions exactly;
- the fix re-applies cleanly after a rollback.

The fixes are independent of each other. Fixes 1 and 2 can ship before or after the manga launch. Fix 3 must come after
the manga migration, in the same push or a later one.

## Before approving

1. Re-read the fix and its rollback. Fix 1 changes TCG behaviour, so ENGINE_LOCK applies: say it in so many words.
2. `npx vitest run packages/core` passes, including `production-fixes.test.ts`, `access-matrix.test.ts` and
   `server-permissions.test.ts`.
3. Fix 2 only: confirm again that nothing in production writes the nine tables with a server key. Search the repo for
   `SUPABASE_SERVICE_ROLE_KEY` and `sb_secret_`. The manga Worker's tables are allow-listed in `apps/edge/src/db.ts`.
   The only other server-key writers are the preview clean-up scripts (`scripts/verify-*-preview`), which target
   preview projects.
4. Save a "before" picture of production, read-only, in the SQL editor:
   - `supabase/verify/manga_preflight.sql` (its "TCG fingerprint" rows);
   - `supabase/verify/access_probe.sql`;
   - `supabase/verify/row_counts.sql`.

## Applying (after approval, one fix per commit)

1. **Pick the version.** Use a 14-digit timestamp later than every migration in `supabase/migrations`.
   `migration-order.test.ts` refuses anything that sorts before the newest applied version. Fix 3 must also sort after
   `20261126170000`.
2. **Copy the file.** Copy `supabase/proposed/production/<fix>.sql` to `supabase/migrations/<version>_<fix>.sql`,
   unchanged. The rollback file stays in `proposed/production/`.
3. **Record it.** Add the version to `APPLIED_TO_PRODUCTION` in `packages/core/test/migration-order.test.ts`, in the
   same commit, so the next migration has to sort after it.
4. **Update the docs.** Mark the fix approved in `docs/security-roadmap.md` (SR-8 or SR-2) and in this file.
5. **Review, then push.** Run the tests, open a reviewed PR and merge it. CI links production and runs
   `supabase db push`, which applies each new migration in its own transaction. A failure rolls that file back, and
   the job fails.
6. **Verify on production,** read-only:
   - `supabase migration list` (or the workflow log) shows the version applied.
   - The preflight's "TCG fingerprint" changes only where expected.
     - Fix 1: the **policies** fingerprint of `pvp_rooms` and `pvp_matches`.
     - Fix 2: the **grants** fingerprint of all nine tables.
     - Fix 3: no TCG change.
   - `row_counts.sql` is unchanged.
   - `access_probe.sql` has no `EXPOSED` rows.
   - The new fingerprints become the baseline for the next comparison.
7. **Smoke-test on production:**
   - Fix 1: create a PvP room, join it from a second account, play a match.
   - Fix 2: a beta login, a reward claim and a Founder List sign-up still work.
   - Fix 3: Admin → Subscribers shows "Ends <date>" for a cancelling subscriber.

## Rolling back

Each `_down.sql` restores the original definitions from the migration that created them. It does nothing unless the
session first says so. The settings are:

- `euphoria.confirm_pvp_integrity_rollback`
- `euphoria.confirm_service_role_read_only_rollback`
- `euphoria.confirm_admin_find_users_rollback`

### Through CI (preferred, minutes)

1. Copy the rollback to `supabase/migrations/<newer version>_revert_<fix>.sql`.
2. Add one line at the top: `set local euphoria.confirm_<…>_rollback = 'yes';`. `set local` lasts only for the
   migration's own transaction.
3. Add the version to `APPLIED_TO_PRODUCTION`.
4. Open a reviewed PR and merge it. CI applies the revert like any other migration.

The migration history stays linear, and the fix's own file stays in history.

### In an emergency (seconds)

The owner runs this in the production SQL editor:

```sql
begin;
set local euphoria.confirm_<…>_rollback = 'yes';
-- paste the body of supabase/proposed/production/<fix>_down.sql
commit;
```

Then bring the repo back in line the same day. Add the revert migration file as in the CI path, and mark it as already
run, so CI doesn't run it again:
`supabase migration repair --status applied <revert version>`. This needs the linked CLI and the owner's access token,
so the owner runs it, never Claude.

Never delete an applied migration file and never edit one. To re-apply a fix after a rollback, add it again as a new
migration with a newer version.

### What a rollback brings back

- **Fix 1:** SR-8. A player can again seat someone in their room without that person joining.
- **Fix 2:** any server key can again write player data.
- **Fix 3:** "Period ends" for portal cancellations. That's only cosmetic: the site still treats access correctly.
