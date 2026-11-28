-- ============================================================================
-- Preflight: is it safe to apply 20261126170000_manga_platform.sql here?
-- ============================================================================
-- READ-ONLY. One SELECT over the system catalogs plus two counts; it changes
-- nothing. Run it in the Supabase SQL Editor of the target project:
--   1. BEFORE the manga migration first reaches that project (in production that
--      happens only through the approved merge, JANUARY_LAUNCH_CHECKLIST.md §11),
--      and save the output;
--   2. again AFTER it, and compare the "TCG fingerprint" rows: they must be
--      identical, because the migration never alters a TCG or site table.
--
-- verdict
--   STOP  An object with a name the manga migration uses already exists. Before
--         the migration has ever run here, that is a hand-made object (from the
--         SQL-editor era) which `create table if not exists` would silently keep
--         or `create or replace function` would silently replace. Don't apply;
--         send the output for review. After the migration has run, STOP rows are
--         expected: they are the manga objects themselves (see step 7).
--   info  Nothing to do; recorded for comparison.
--
-- The two name lists below must match the migration exactly. A test
-- (packages/core/test/unified-account.test.ts) fails if they drift.
--
-- Read-only is enforced, not just promised: the first statement makes the rest
-- of this script one read-only transaction, so Postgres itself rejects any write
-- (error 25006). Step 0 reports it: expect "on". The SQL Editor sends the file
-- as one script, which is one transaction. psql sends statements one by one, so
-- there add --single-transaction (without it step 0 says "off", verdict CHECK):
--   psql "<connection>" --single-transaction -v ON_ERROR_STOP=1 -f supabase/verify/manga_preflight.sql
-- ============================================================================
set transaction read only;

with
manga_relations(name) as (values
  -- tables
  ('access_grants'), ('analytics_events'), ('app_admins'), ('billing_customers'),
  ('billing_disputes'), ('billing_invoices'), ('billing_refunds'),
  ('email_verification_tokens'), ('manga_arcs'), ('manga_bookmarks'),
  ('manga_chapter_pages'), ('manga_chapters'), ('manga_reading_progress'),
  ('manga_series'), ('manga_volumes'), ('media_assets'), ('reader_accounts'),
  ('roadmap_items'), ('site_settings'), ('stripe_events'), ('subscriptions'),
  -- explicitly named indexes (index names share one namespace per schema)
  ('access_grants_reference_key'), ('access_grants_user_idx'), ('access_grants_waiting_idx'),
  ('analytics_events_chapter_idx'), ('analytics_events_time_idx'), ('billing_invoices_paid_idx'),
  ('billing_invoices_review_idx'), ('billing_invoices_user_idx'), ('billing_refunds_created_idx'),
  ('email_verification_tokens_user_idx'), ('manga_chapter_pages_asset_idx'),
  ('manga_chapters_number_unique'), ('manga_chapters_release_idx'),
  ('manga_reading_progress_recent_idx'), ('subscriptions_status_idx'), ('subscriptions_user_idx')
),
manga_functions(name) as (values
  ('active_access_grant'), ('admin_find_users'), ('admin_grant_access'), ('admin_import_grants'),
  ('admin_metrics'), ('consume_email_verification'), ('has_premium_access'), ('is_admin'),
  ('manga_append_pages'), ('manga_attributed_events'), ('manga_delete_page'),
  ('manga_manifest_source'), ('manga_reorder_pages'), ('manga_sync_page_count'),
  ('manga_touch_updated_at'), ('manga_upcoming_chapters'), ('media_public_asset'),
  ('my_admin_status'), ('stripe_event_begin'), ('stripe_event_finish'), ('verified_user_for_email')
),
tcg_tables(name) as (values
  ('profiles'), ('match_history'), ('owned_cards'), ('reward_events'), ('active_decks'),
  ('feedback_reports'), ('pvp_rooms'), ('pvp_matches'), ('interest_signups')
),
checks(step, kind, object, detail, verdict) as (
  -- 0. This script ran inside a read-only transaction.
  select 0, 'read-only transaction', 'transaction_read_only',
         current_setting('transaction_read_only'),
         case when current_setting('transaction_read_only') = 'on' then 'info' else 'CHECK' end
  union all
  -- 1. Manga relation names already taken in public.
  select 1, 'name already used', c.relname::text,
         case c.relkind when 'r' then 'table' when 'p' then 'table' when 'v' then 'view'
           when 'm' then 'materialized view' when 'i' then 'index' when 'I' then 'index'
           when 'S' then 'sequence' when 'f' then 'foreign table' else 'relation' end,
         'STOP'
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join manga_relations m on m.name = c.relname
   where n.nspname = 'public'
  union all
  -- 2. Manga function names already taken in public (any signature).
  select 2, 'name already used',
         p.proname::text || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         'function', 'STOP'
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join manga_functions f on f.name = p.proname
   where n.nspname = 'public'
  union all
  -- 3. TCG and site tables: RLS, policy count, and short fingerprints of their
  --    policies, columns and grants. Compare before and after the migration.
  select 3, 'TCG fingerprint', t.name,
         coalesce((
           select (case when c.relrowsecurity then 'RLS on' else 'RLS OFF' end)
               || '; ' || (select count(*) from pg_policies p
                            where p.schemaname = 'public' and p.tablename = t.name) || ' policies'
               || '; policies ' || left(md5(coalesce((
                    select string_agg(p.policyname || ':' || p.cmd || ':' || coalesce(p.qual, '')
                                      || ':' || coalesce(p.with_check, ''), '|' order by p.policyname)
                      from pg_policies p where p.schemaname = 'public' and p.tablename = t.name), '')), 8)
               || '; columns ' || left(md5(coalesce((
                    select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod)
                                      || ':' || a.attnotnull::text, '|' order by a.attnum)
                      from pg_attribute a
                     where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '')), 8)
               || '; grants ' || left(md5(coalesce((
                    select string_agg(g.grantee || ':' || g.privilege_type, '|'
                                      order by g.grantee, g.privilege_type)
                      from information_schema.role_table_grants g
                     where g.table_schema = 'public' and g.table_name = t.name), '')), 8)
             from pg_class c
             join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relname = t.name and c.relkind in ('r', 'p')
         ), 'not present'),
         'info'
    from tcg_tables t
  union all
  -- 4. Triggers on auth.users fire for every sign-up, TCG and manga alike.
  select 4, 'trigger on auth.users', tg.tgname::text, pg_get_triggerdef(tg.oid), 'info'
    from pg_trigger tg
   where tg.tgrelid = 'auth.users'::regclass and not tg.tgisinternal
  union all
  -- 5. How much this project is used (counts only, no personal data).
  select 5, 'usage', 'auth.users',
         (select count(*) from auth.users)::text || ' accounts; last sign-in '
           || coalesce((select max(last_sign_in_at)::date::text from auth.users), 'never'),
         'info'
  union all
  -- 6. Whether migrations were recorded by the CLI (GitHub workflow) or pasted by hand.
  select 6, 'migration history', 'supabase_migrations.schema_migrations',
         case when to_regclass('supabase_migrations.schema_migrations') is null
              then 'missing: migrations so far were applied by hand in the SQL editor'
              else 'present' end,
         'info'
  union all
  -- 7. Whether the manga migration is already here.
  select 7, 'manga migration', 'public.reader_accounts',
         case when to_regclass('public.reader_accounts') is null
              then 'not applied yet: any STOP row above is a conflict'
              else 'already applied: the STOP rows above are its own objects' end,
         'info'
)
select step, kind, object, detail, verdict
  from checks
 order by step, object;
