-- ============================================================================
-- Row counts: how many rows every table holds, for a backup's before and after.
-- ============================================================================
-- READ-ONLY, and enforced: the first statement makes this script one read-only
-- transaction (step 0 must say "on"). It returns one number per table and no
-- row data.
--
-- Run it on production right before the backup (docs/backup-recovery.md), and
-- again on the isolated restore copy. The two CSVs must be identical:
--   node scripts/staging/capture.mjs compare <production-counts.csv> <restored-counts.csv>
--
-- In the SQL Editor: run, then "Download CSV". In psql:
--   psql "<connection>" --single-transaction -v ON_ERROR_STOP=1 --csv -f supabase/verify/row_counts.sql
-- ============================================================================
set transaction read only;

with tables as (
  select n.nspname::text as schema_name, c.relname::text as table_name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and n.nspname in ('public', 'auth', 'supabase_migrations')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
)
select 0 as step, 'read-only transaction' as kind, 'transaction_read_only' as object,
       current_setting('transaction_read_only') as definition,
       case when current_setting('transaction_read_only') = 'on' then 'info' else 'CHECK' end as verdict
union all
select 20, 'row count', t.schema_name || '.' || t.table_name,
       (xpath('/row/n/text()',
              query_to_xml(format('select count(*) as n from %I.%I', t.schema_name, t.table_name), false, true, '')))[1]::text,
       'info'
  from tables t
 order by 1, 3;
