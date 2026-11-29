-- ============================================================================
-- Schema capture: the exact structure of a Supabase project's public schema.
-- ============================================================================
-- READ-ONLY, and enforced: the first statement makes this script one read-only
-- transaction, so Postgres rejects any write (step 0 must say "on"). It reads the
-- system catalogs only. It returns NO row data: no player, email or card, only
-- the definitions of tables, columns, constraints, indexes, RLS policies,
-- triggers, functions, permissions, views, Realtime publications and roles.
--
-- Why: five TCG tables were made by hand in the dashboard and have no
-- migration, and the read-only preflight showed four of them differ from what
-- apps/web/README.md documents (docs/production-schema.md). This output is what
-- staging is rebuilt from (supabase/staging/tcg_baseline.sql).
--
-- Run it in the SQL Editor of the project, then "Download CSV". In psql:
--   psql "<connection>" --single-transaction -v ON_ERROR_STOP=1 -f supabase/verify/schema_capture.sql
--
-- verdict
--   REVIEW  The definition contains something that looks like an email address,
--           a key or a password. Hand-made functions and policies sometimes do.
--           Read those rows before sharing the output, and blank anything
--           private.
--   CHECK   Step 0 is not "on": the script did not run read-only (psql without
--           --single-transaction). Nothing was written, but rerun it properly.
--   info    Recorded as is.
--
-- Keep the CSV out of git: supabase/verify/*.csv is ignored.
-- ============================================================================
set transaction read only;

with
public_relations as (
  select c.oid, c.relname::text as name, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
         pg_get_userbyid(c.relowner)::text as owner
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     -- objects that belong to an extension are the extension's, not ours
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
),
public_functions as (
  select p.oid, p.proname::text || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
         p.prokind, p.prosecdef, pg_get_userbyid(p.proowner)::text as owner, p.proacl
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
),
catalog_rows(step, kind, object, definition) as (
  -- 0. This script ran inside a read-only transaction.
  select 0, 'read-only transaction'::text, 'transaction_read_only'::text, current_setting('transaction_read_only')
  union all
  -- 1. Postgres version (staging should be on the same major version).
  select 1, 'server', 'server_version', current_setting('server_version')
  union all
  -- 2. Schemas (a hand-made schema would show up here).
  select 2, 'schema', n.nspname::text, 'owner ' || pg_get_userbyid(n.nspowner)
    from pg_namespace n
   where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  union all
  -- 3. Extensions.
  select 3, 'extension', e.extname::text, e.extversion || ' in schema ' || e.extnamespace::regnamespace::text
    from pg_extension e
  union all
  -- 4. Roles (names and flags only; passwords are never readable).
  select 4, 'role', r.rolname::text,
         coalesce(nullif(concat_ws(', ',
           case when r.rolcanlogin then 'login' end,
           case when r.rolbypassrls then 'bypassrls' end,
           case when r.rolsuper then 'superuser' end), ''), 'no login')
    from pg_roles r
   where r.rolname !~ '^pg_'
  union all
  -- 5. Tables, views and sequences in public, with owner and RLS.
  select 5, 'relation', t.name,
         case t.relkind when 'r' then 'table' when 'p' then 'partitioned table' when 'v' then 'view'
           when 'm' then 'materialized view' when 'f' then 'foreign table' else 'sequence' end
         || '; owner ' || t.owner
         || case when t.relkind in ('r', 'p')
              then '; RLS ' || case when t.relrowsecurity then 'on' else 'OFF' end
                   || case when t.relforcerowsecurity then ' (forced)' else '' end
              else '' end
    from public_relations t
  union all
  -- 6. Columns, in their physical order (table.NNN name).
  select 6, 'column', t.name || '.' || lpad(a.attnum::text, 3, '0') || ' ' || a.attname,
         format_type(a.atttypid, a.atttypmod)
         || case when a.attnotnull then ' not null' else '' end
         || coalesce(' default ' || pg_get_expr(ad.adbin, ad.adrelid), '')
         || case a.attidentity when 'a' then ' generated always as identity'
                               when 'd' then ' generated by default as identity' else '' end
         || case when a.attgenerated = 's' then ' generated (stored)' else '' end
    from public_relations t
    join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
   where t.relkind in ('r', 'p', 'v', 'm', 'f')
  union all
  -- 7. Constraints: primary keys, foreign keys (with their on delete), checks, uniques.
  --    NOT NULL is shown on its column (step 6). Postgres 18 also lists it here
  --    as a constraint, and 17 doesn't, so it's left out to keep the output
  --    identical across versions.
  select 7, 'constraint', t.name || '.' || co.conname, pg_get_constraintdef(co.oid)
    from public_relations t
    join pg_constraint co on co.conrelid = t.oid
   where co.contype <> 'n'
  union all
  -- 8. Indexes.
  select 8, 'index', i.tablename || '.' || i.indexname, i.indexdef
    from pg_indexes i
   where i.schemaname = 'public'
  union all
  -- 9. RLS policies, complete.
  select 9, 'policy', p.tablename || '.' || p.policyname,
         'as ' || lower(p.permissive) || ' for ' || lower(p.cmd) || ' to ' || array_to_string(p.roles, ', ')
         || coalesce(' using (' || p.qual || ')', '')
         || coalesce(' with check (' || p.with_check || ')', '')
    from pg_policies p
   where p.schemaname = 'public'
  union all
  -- 10. Triggers on public tables, and on auth.users (they fire on every sign-up).
  select 10, 'trigger', c.relnamespace::regnamespace::text || '.' || c.relname || '.' || tg.tgname,
         pg_get_triggerdef(tg.oid)
    from pg_trigger tg
    join pg_class c on c.oid = tg.tgrelid
   where not tg.tgisinternal
     and (c.relnamespace = 'public'::regnamespace or tg.tgrelid = to_regclass('auth.users'))
  union all
  -- 11. Functions in public, with security mode, owner, EXECUTE grants and full source.
  select 11, 'function', f.name,
         case f.prokind when 'p' then 'procedure' when 'a' then 'aggregate' when 'w' then 'window' else 'function' end
         || case when f.prosecdef then '; SECURITY DEFINER' else '' end
         || '; owner ' || f.owner
         || '; execute: ' || coalesce(array_to_string(f.proacl, ' '), 'default (PUBLIC)')
         || case when f.prokind in ('f', 'p') then E'\n' || pg_get_functiondef(f.oid) else '' end
    from public_functions f
  union all
  -- 12. Table privileges per role.
  select 12, 'table grants', g.table_name::text || ' -> ' || g.grantee::text,
         string_agg(g.privilege_type::text, ', ' order by g.privilege_type::text)
    from information_schema.role_table_grants g
   where g.table_schema = 'public'
   group by g.table_name, g.grantee
  union all
  -- 13. Column privileges that are not implied by a table privilege.
  select 13, 'column grants', cp.table_name::text || '.' || cp.column_name::text || ' -> ' || cp.grantee::text,
         string_agg(cp.privilege_type::text, ', ' order by cp.privilege_type::text)
    from information_schema.column_privileges cp
   where cp.table_schema = 'public'
     and not exists (select 1 from information_schema.role_table_grants g
                      where g.table_schema = 'public' and g.table_name = cp.table_name
                        and g.grantee = cp.grantee and g.privilege_type = cp.privilege_type)
   group by cp.table_name, cp.column_name, cp.grantee
  union all
  -- 14. View definitions.
  select 14, 'view', t.name, pg_get_viewdef(t.oid, true)
    from public_relations t
   where t.relkind in ('v', 'm')
  union all
  -- 15. Realtime: tables published to clients (PvP may rely on this).
  select 15, 'publication', pt.pubname::text || ' -> ' || pt.schemaname::text || '.' || pt.tablename::text, 'published'
    from pg_publication_tables pt
  union all
  -- 16. Event triggers (database-wide hooks).
  select 16, 'event trigger', et.evtname::text,
         et.evtevent::text || ' -> ' || et.evtfoid::regproc::text
         || case et.evtenabled when 'D' then ' (disabled)' else '' end
    from pg_event_trigger et
)
select step, kind, object, definition,
       case when step = 0 and definition <> 'on' then 'CHECK'
            when definition ~* '(sk|rk)_(live|test)_|whsec_|sb_secret_|eyJ[A-Za-z0-9_-]{10,}|passw(or)?d[[:space:]]*(=|:)|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}'
              then 'REVIEW'
            else 'info' end as verdict
  from catalog_rows
 order by step, object;
