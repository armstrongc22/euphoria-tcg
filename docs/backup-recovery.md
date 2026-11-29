# Production backup and recovery (Supabase)

Prepared 2026-11-29 and revised the same day. The coverage table was checked against pg_dump 17's source and docs and
against Supabase's backup, restore and API-key docs. Every step is the owner's. A backup needs the production
database password, which Claude never sees and never asks for. Nothing here writes to the production database.

## Where things stand

- **Production has no backup today.** Supabase Free includes no automatic backups. Supabase's advice for Free projects
  is to "regularly export their data using the Supabase CLI `db dump` command and maintain off-site backups". The live
  beta and the Founder List (9 accounts on 2026-11-29) have no restore point.
- **Pro, from January:** daily backups kept 7 days, restorable from the dashboard. Point-in-time recovery is a paid
  add-on and is not planned.
- **So:** take a backup **now**, and again **immediately before the manga migration**, even on Pro. A Pro restore
  replaces the whole project; your own file can repair a single table.

## What the backup preserves, and what it doesn't

The dump below is `pg_dump --schema=public --schema=auth --schema=supabase_migrations`. With `--schema`, pg_dump 17
keeps everything **inside** those schemas and leaves out objects that belong to the whole database.

| Preserved (structure and rows) | How |
|---|---|
| **Accounts:** `auth.users`, `auth.identities`, sessions, refresh tokens, MFA factors, every `auth` table | `--schema=auth`. The `postgres` role reads all of `auth` (it holds `pg_read_all_data`). |
| **Player data:** every row of the nine TCG and site tables, later the manga tables | `--schema=public` |
| **Schema:** tables, columns, defaults, constraints, indexes, views, sequences and their current values | in the schemas |
| **Functions and triggers:** `join_pvp_room`, `touch_updated_at`, the PvP triggers; triggers on `auth.users` (none today) | dumped with their schema and table |
| **Permissions:** every GRANT on the dumped tables and functions, RLS on/off, every RLS policy, per-schema default privileges | pg_dump keeps ACLs unless `--no-privileges` |
| **Migration history:** `supabase_migrations.schema_migrations` | `--schema=supabase_migrations` |

| **Not** in the backup | Why | What to do |
|---|---|---|
| **Realtime publication entries** (`pvp_rooms`, `pvp_matches` in `supabase_realtime`) | pg_dump with `--schema` never dumps publications or their table lists | After any restore: `alter publication supabase_realtime add table public.pvp_rooms, public.pvp_matches;`, then check step 15 of the schema capture. PvP falls back to polling until then. |
| Roles (`anon`, `authenticated`, `service_role`, …, and any future custom role) | roles belong to the cluster, not a database | Every Supabase project has its own. A future custom role (`manga_worker`) is re-created from `supabase/proposed/`. |
| Extensions (`pgcrypto`, `uuid-ossp`, `pg_stat_statements`, `supabase_vault`) | not dumped with `--schema` | Present in every new Supabase project. For a local restore, `scripts/backup/restore-test-prep.sql` adds them. |
| Supabase's event triggers, `storage`, `realtime`, `vault`, `graphql` schemas | Supabase-managed | Recreated by the platform. The code uses no Storage and no Vault today. |
| **Auth settings:** Confirm email OFF, Site URL, redirect URLs, providers, email templates, SMTP, rate limits, MFA, JWT expiry | dashboard configuration, not data | Record them by hand (below) |
| **API keys and JWT signing keys** | never exported; a new project gets new ones | After a project restore, update every place that holds them (Recovery). Players stay signed out until they sign in again. Their passwords still work, because the hashes are in the backup. |
| Database and network settings, Realtime settings, integrations | project settings | Record them by hand |
| **Outside Supabase:** R2 media files (manga pages, from launch), Worker code and secrets, Stripe, DNS, GitHub secrets | different services | Code is in git. **Keep the original page and cover files that were uploaded to R2.** Stripe is billing's source of truth. Secrets can be re-issued from each dashboard. |

**The backup file is sensitive.** It holds every player's email address and password hash. Keep it encrypted, outside
the repo and out of any unencrypted cloud folder, and never send it to anyone, Claude included. `.gitignore` refuses
`*.dump`, `*.7z`, `euphoria-prod-*`, `backups/` and `supabase/verify/*.csv`, but keep the files outside the repo folder
anyway.

## Taking the backup (pg_dump, no Docker)

1. **Install PostgreSQL 17** (free): postgresql.org → Download → Windows. pg_dump refuses any server newer than
   itself. Production is **17.11**, so version 16 won't work.
   - For the backup alone, select **Command Line Tools**.
   - Also select **PostgreSQL Server** if you'll run the isolated restore test. It listens on this computer only.
2. **Connection string:** Dashboard → **Connect** → **Session pooler**. On Free, the direct connection is IPv6 only,
   and the pooler works over IPv4.
   - It looks like `postgresql://postgres.<ref>:[YOUR-PASSWORD]@<pooler-host>:5432/postgres`.
   - **Delete the `:[YOUR-PASSWORD]` part**, so pg_dump asks for the password and it never lands in your shell
     history.
   - No database password? Use Project Settings → Database → **Reset database password**. The site and the TCG use API
     keys, so they're unaffected. **The GitHub secret `SUPABASE_DB_PASSWORD` must then be updated**, or the January
     migration workflow fails.
3. **The "before" records**, read-only, in the production SQL editor, same day. Download each as CSV into a folder
   outside the repo:
   - `supabase/verify/row_counts.sql`: one number per table, no data;
   - `supabase/verify/schema_capture.sql`: the structure (the 2026-11-29 capture is already in the repo, in
     `supabase/staging/production-structure.json`).
4. **Dump** (PowerShell, in a folder **outside the repo**, ideally on an encrypted drive):

   ```powershell
   $conn  = "postgresql://postgres.<ref>@<pooler-host>:5432/postgres"
   $stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
   # Everything needed to restore: data and structure, compressed, restorable table by table.
   pg_dump --dbname $conn --format=custom --schema=public --schema=auth --schema=supabase_migrations --file "euphoria-prod-$stamp.dump"
   if ($LASTEXITCODE -ne 0) { throw "pg_dump failed: the backup is incomplete" }
   # The public schema as readable SQL (structure only, no data).
   pg_dump --dbname $conn --schema-only --schema=public --file "euphoria-prod-schema-$stamp.sql"
   ```

   A *permission denied for table …* error means the backup is **incomplete**. Don't work around it with
   `--exclude-table`. Tell Claude the table's name (only the name).
5. **Verify** (next section). Then **encrypt and store:** put the files and the two CSVs in a 7-Zip archive with
   AES-256 and a strong password (7-Zip is free), or on a BitLocker drive. Keep the newest two. Delete them 30 days
   after the launch is stable, unless the privacy policy says otherwise.

## Verifying the backup, without opening any data

```powershell
$dump = "euphoria-prod-$stamp.dump"
# 1. The table of contents reads, and lists every table's data.
pg_restore --list $dump | Select-String "TABLE DATA"
# 2. Every block reads to the end (catches a truncated or corrupt file). Output goes nowhere.
pg_restore --file - $dump | Out-Null; if ($LASTEXITCODE -ne 0) { throw "the dump does not read" }
# 3. A fingerprint, to check copies and the encrypted archive later.
Get-FileHash -Algorithm SHA256 $dump | Format-List
```

Expect `TABLE DATA` lines for:
- `public`: `profiles`, `match_history`, `owned_cards`, `reward_events`, `active_decks`, `feedback_reports`,
  `pvp_rooms`, `pvp_matches`, `interest_signups`;
- `auth`: `users`, `identities` and the other auth tables;
- `supabase_migrations`: `schema_migrations`.

Write the SHA-256 next to the archive. The strongest check, a real restore, is the next section.

## Isolated restore test (local, about 20 minutes)

This proves the file restores and that nothing is lost. It uses a database on your own computer, never staging (which
must hold synthetic data only) and never a cloud project. It needs the PostgreSQL Server from step 1. Run in
PowerShell, from the repo folder, with the backup and the "before" CSVs in a folder outside the repo:

```powershell
createdb -h localhost -U postgres euphoria_restore_test
psql -h localhost -U postgres -d euphoria_restore_test -v ON_ERROR_STOP=1 -f scripts/backup/restore-test-prep.sql
pg_restore -h localhost -U postgres -d euphoria_restore_test --single-transaction --exit-on-error "<backup folder>\euphoria-prod-<stamp>.dump"
psql -h localhost -U postgres -d euphoria_restore_test -c "alter publication supabase_realtime add table public.pvp_rooms, public.pvp_matches;"
# The "after" records, read-only, from the restored copy:
psql -h localhost -U postgres -d euphoria_restore_test --single-transaction --csv -f supabase/verify/row_counts.sql -o "<backup folder>\restored-counts.csv"
psql -h localhost -U postgres -d euphoria_restore_test --single-transaction --csv -f supabase/verify/schema_capture.sql -o "<backup folder>\restored-capture.csv"
# Compare, locally. Both must print "Identical."
node scripts/staging/capture.mjs compare "<backup folder>\prod-counts.csv" "<backup folder>\restored-counts.csv"
node scripts/staging/capture.mjs compare supabase/staging/production-structure.json "<backup folder>\restored-capture.csv"
# Then remove the copy.
dropdb -h localhost -U postgres euphoria_restore_test
```

- `restore-test-prep.sql` refuses any database not named `euphoria_restore_test`, and any database that isn't
  empty. Every Supabase database is named `postgres`, so it can't run there.
- **Identical row counts** for every `public`, `auth` and `supabase_migrations` table prove that accounts, player data
  and migration history all restored.
- **An identical capture** proves the same for structure: all nine TCG and site tables with their columns,
  constraints, indexes, RLS, policies, triggers, functions, grants, and the Realtime entries re-added above.
- If `pg_restore` stops, the whole restore is undone (`--single-transaction`). Send Claude the error line only (no
  data), and nothing else changes.
- The second compare uses the repo's structure from 2026-11-29. If production's structure has changed since, compare
  against that day's own capture CSV instead.

## Project settings to record by hand

These live in the dashboard, not the database. Keep the values in a private note stored with the backup, not in the
repo, because some are secrets (SMTP).

| Where (Dashboard) | Record |
|---|---|
| Authentication → Sign In / Providers | enabled providers; **Confirm email: OFF** (ENGINE_LOCK); anonymous sign-ins |
| Authentication → URL Configuration | Site URL, every redirect URL |
| Authentication → Emails | templates you changed, SMTP host and sender (the password is re-entered, not recorded) |
| Authentication → Rate Limits, Multi-Factor, Sessions | each value; JWT expiry |
| Project Settings → API / Data API | exposed schemas, max rows |
| Database → Publications | `supabase_realtime`: `pvp_rooms`, `pvp_matches` |
| Project Settings → Database | SSL enforcement, network restrictions, pooler mode and size |

## Before the manga migration (January, Phase A)

All in this order, on the same day, before the merge that applies the migration:
1. `supabase/verify/manga_preflight.sql` (read-only): no `STOP` rows. Save the CSV.
2. `supabase/verify/row_counts.sql` and `schema_capture.sql` (read-only). Save both CSVs.
3. The backup above, verified, plus a fresh settings record.
4. Only then the merge (`JANUARY_LAUNCH_CHECKLIST.md` §6 and §11).
5. Afterwards:
   - rerun the preflight: its TCG fingerprint rows must equal step 1's;
   - rerun the row counts: the TCG, site and auth numbers must be unchanged;
   - rerun `supabase/verify/access_probe.sql`: no `EXPOSED` rows, now with the manga tables included.

## Recovery: which tool for which failure

| What went wrong | TCG affected? | Recovery | What is lost |
|---|---|---|---|
| The manga migration fails partway | No: it only adds objects | The rollback script `supabase/rollback/20261126170000_manga_platform_down.sql`. Every drop is `if exists`, so a partial state is fine. Then `supabase migration repair --status reverted 20261126170000`. Whether `db push` already rolled the file back isn't documented, so check with the preflight's step 7. | Nothing |
| The manga misbehaves after launch | No | `JANUARY_LAUNCH_CHECKLIST.md` §13: kill switch, UI flag off, Worker rollback. The rollback script only as a last resort. | Manga data, only with the script |
| A TCG table is damaged (any cause) | Yes | **Targeted repair:** restore that table's rows from the backup into a scratch schema, compare, then repair with SQL. Claude prepares the exact statements with you, and nothing runs without your approval. | Changes to that table since the backup |
| The project is lost or unrecoverable | Yes | See "Restoring into a new project" below. | Everything since the backup |
| On Pro (January on) | — | Dashboard → Database → Backups restores the whole project to a daily point. Re-add the Realtime entries afterwards if PvP stops updating live. | Everything since that point, in every table |

A targeted repair starts locally, from the backup, and sends nothing anywhere:

```powershell
# One table's rows, as SQL, from the backup (local file only; it holds player data, so delete it afterwards).
pg_restore --data-only --table=owned_cards --file "owned_cards-from-backup.sql" "euphoria-prod-<stamp>.dump"
```

### Restoring into a new project

1. Free allows 2 active projects, so pause staging first.
2. Create the project in the production organisation.
3. Restore in two parts:
   - **Structure and player data:** `pg_restore --schema=public --schema=supabase_migrations --no-owner`. `auth` is
     left out because a new project already has its own `auth` schema, and since April 2025 Supabase doesn't let
     the `postgres` role create objects in it.
   - **Accounts:** `auth` rows only (`pg_restore --data-only --schema=auth`), inside `SET session_replication_role =
     replica`. This follows Supabase's own restore guide
     (supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore). The new project's auth tables may be
     newer than the backup's. A column error means that: stop and tell Claude the message.
4. Re-add the Realtime entries.
5. Re-enter the recorded settings.
6. Point everything at the new project:
   - GitHub variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`;
   - the Worker's Supabase URL and secret key;
   - `SUPABASE_PROJECT_REF` and `PRODUCTION_SUPABASE_PROJECT_REF`;
   - the GitHub secret `SUPABASE_DB_PASSWORD`.
7. Run the isolated test's checks against the new project with the read-only scripts: row counts and capture.

Rehearse this path on a local copy first if it is ever needed. It has not been rehearsed against a real Supabase
project, because doing so would put real accounts into a second project.

## Schema-only rehearsal into staging

Staging is built from `supabase/staging/tcg_baseline.sql`, which is generated from production's capture and proved
identical (`staging.md`). The backup's schema-only SQL file is a second, independent route to the same structure,
and it holds no player data, so it is safe for staging.
1. Load it into a **new, empty** staging project with
   `psql --dbname <STAGING connection> --single-transaction -v ON_ERROR_STOP=1 --file euphoria-prod-schema-<stamp>.sql`.
   Check the connection names the staging ref, never production's.
2. Apply only the manga migration. The others are already in the file.
3. Staging's capture must then compare identical to production's.

**Never restore the data part into staging.**
