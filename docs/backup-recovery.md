# Production backup and recovery (Supabase)

Prepared 2026-11-29. Every step is the owner's: a backup needs the production database password, which Claude never
sees and never asks for. Nothing here writes to the production database. Sources: Supabase's pricing, backups and
connection pages, read 2026-11-29. Check them again before January.

## Where things stand

- **Production has no backup today.** Supabase Free includes no automatic backups ("Not included" on the pricing
  page). Supabase recommends that Free projects export their data regularly themselves. The live beta and the Founder
  List (9 accounts on 2026-11-29) have no restore point.
- **Pro, from January:** daily backups kept 7 days, restorable from the dashboard. Point-in-time recovery is a paid
  add-on and is not planned.
- **So:** take a backup **now** (Free has nothing else), and again **immediately before the manga migration**, even
  on Pro. A Pro restore replaces the whole project. Your own file lets you repair a single table.

## What a backup holds, and what it does not

| In the backup | Not in the backup: record by hand |
|---|---|
| The `public` schema: every table, column, constraint, index, RLS policy, function, trigger and grant | **Auth settings**: confirm-email OFF, Site URL, redirect URLs, providers, MFA, JWT expiry, rate limits, SMTP |
| Every row of the TCG and site tables | API keys and the JWT signing setup |
| `auth.users` and `auth.identities` (accounts, emails, password hashes) | Storage *files* (the database holds only their metadata; the code uses no Storage today) |
| `supabase_migrations.schema_migrations` (which migrations ran) | Realtime and project settings, Edge Functions (none) |

**The file is sensitive.** It contains every player's email address and password hash. Treat it like a password
vault: encrypted, never in the repo, never in an unencrypted cloud folder, never sent to anyone (Claude included).

## Taking the backup (Option A, recommended: `pg_dump`, no Docker)

1. **Install the PostgreSQL command-line tools**, version 17 (free): postgresql.org → Download → Windows. In the
   installer, select **Command Line Tools** only. `pg_dump` must be the same major version as the server or newer.
   The server version is step 1 of `supabase/verify/schema_capture.sql`; version 17 dumps 15 and 17.
2. **Connection string:** Dashboard → **Connect** → **Session pooler**. On Free, the direct connection is IPv6
   only, and the pooler works over IPv4 on every plan. It looks like
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@<pooler-host>:5432/postgres`. **Delete the `:[YOUR-PASSWORD]`
   part**, so `pg_dump` asks for the password instead of it landing in your shell history.
   - You don't know the database password? Project Settings → Database → **Reset database password**. The site and
     the TCG are unaffected (they use API keys), but **the GitHub secret `SUPABASE_DB_PASSWORD` must then be
     updated**, or the migration workflow fails at the January merge.
3. **Dump** (PowerShell, in a folder **outside the repo**, ideally on an encrypted drive):

   ```powershell
   $conn  = "postgresql://postgres.<ref>@<pooler-host>:5432/postgres"
   $stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
   # Everything needed to restore: data and structure, compressed, restorable table by table.
   pg_dump --dbname $conn --format=custom --schema=public --schema=auth --schema=supabase_migrations --file "euphoria-prod-$stamp.dump"
   # The public schema as readable SQL (structure only, no data). This is also what staging can be built from.
   pg_dump --dbname $conn --schema-only --schema=public --file "euphoria-prod-schema-$stamp.sql"
   ```

   If `pg_dump` stops with *permission denied for table …*, rerun with `--exclude-table=<that table>` and tell
   Claude the table's name (only the name).
4. **Check the backup** without opening any data:

   ```powershell
   pg_restore --list "euphoria-prod-$stamp.dump" | Select-String "TABLE DATA"
   ```

   Expect `TABLE DATA` lines for `public` `profiles`, `match_history`, `owned_cards`, `reward_events`,
   `active_decks`, `feedback_reports`, `pvp_rooms`, `pvp_matches` and `interest_signups`, for `auth` `users` and
   `identities`, and for `supabase_migrations` `schema_migrations`. Note the file sizes.
5. **Record the row counts** at the same moment, read-only in the SQL editor (`JANUARY_LAUNCH_CHECKLIST.md` §6
   step 3):

   ```sql
   select (select count(*) from auth.users) accounts, (select count(*) from public.profiles) profiles,
          (select count(*) from public.owned_cards) owned_cards, (select count(*) from public.reward_events) reward_events,
          (select count(*) from public.match_history) matches, (select count(*) from public.interest_signups) founder_list;
   ```

6. **Encrypt and store:** put both files in a 7-Zip archive with AES-256 and a strong password (7-Zip is free), or
   on a BitLocker drive. Keep the newest two. Delete them 30 days after the launch is stable, unless the privacy
   policy says otherwise.

**Option B: the Supabase CLI.** `supabase db dump` is Supabase's official path, and it writes `roles.sql`,
`schema.sql` and `data.sql`. It runs `pg_dump` inside Docker, so it needs Docker Desktop. Follow the commands exactly
as written in Supabase's guide (supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore). Option A
needs nothing but the free client tools.

## Before the manga migration (January, Phase A)

All in this order, on the same day, before the merge that applies the migration:
1. `supabase/verify/manga_preflight.sql` (read-only): no `STOP` rows. Save the CSV.
2. `supabase/verify/schema_capture.sql` (read-only): save the CSV.
3. The backup above, checked with `pg_restore --list`, plus the row counts.
4. Only then the merge (`JANUARY_LAUNCH_CHECKLIST.md` §6 and §11).
5. Afterwards, rerun the preflight. Its TCG fingerprint rows must equal step 1's, and the row counts must be
   unchanged.

## Recovery: which tool for which failure

| What went wrong | TCG affected? | Recovery | What is lost |
|---|---|---|---|
| The manga migration fails partway | No: it only adds objects | The rollback script `supabase/rollback/20261126170000_manga_platform_down.sql`. Every drop is `if exists`, so a partial state is fine. Then `supabase migration repair --status reverted 20261126170000`. Whether `db push` already rolled the file back is not documented, so check with the preflight's step 7. | Nothing |
| The manga misbehaves after launch | No | `JANUARY_LAUNCH_CHECKLIST.md` §13: kill switch, UI flag off, Worker rollback. The rollback script only as a last resort. | Manga data, only with the script |
| A TCG table is damaged (any cause) | Yes | **Targeted repair:** restore that table's rows from the backup into a scratch schema, compare, then repair with SQL. Claude prepares the exact statements with you, and nothing runs without your approval. | Changes to that table since the backup |
| The project is lost or unrecoverable | Yes | Restore the backup into a **new** project (Supabase's restore guide), then point the site, the TCG and the Worker at it: GitHub variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, the Worker's Supabase values, and `SUPABASE_PROJECT_REF`. Auth settings come from your notes. Free allows 2 active projects, so pause staging first. | Everything since the backup |
| On Pro (January on) | — | Dashboard → Database → Backups restores the whole project to a daily point | Everything since that point, in every table |

A targeted repair starts locally, from the backup, and sends nothing anywhere:

```powershell
# One table's rows, as SQL, from the backup (local file only).
pg_restore --data-only --table=owned_cards --file "owned_cards-from-backup.sql" "euphoria-prod-<stamp>.dump"
```

## Rehearsal: proving the backup restores, without copying data

**Never restore production data into staging.** Staging holds synthetic data only (`staging.md`). The schema half is
safe to rehearse, and it is also the most faithful way to build staging. Into a **new, empty** staging project:

```powershell
$staging = "postgresql://postgres.<STAGING-ref>@<pooler-host>:5432/postgres"   # check: the STAGING ref, never production's
psql --dbname $staging --single-transaction -v ON_ERROR_STOP=1 --file "euphoria-prod-schema-<stamp>.sql"
```

Then apply the manga migration (and only that one: the others are already in the restored schema), and seed
synthetic data. Run `supabase/verify/manga_preflight.sql` in staging: **its TCG fingerprint rows must equal
production's**. That is the objective proof that staging reproduces production's structure. If `psql` stops on an
object that already exists in every Supabase project (the `public` schema or an extension), tell Claude the line, and
the file gets the matching lines commented out, as Supabase's guide does for `supabase_admin` ownership.
