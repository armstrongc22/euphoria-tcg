-- ════════════════════════════════════════════════════════════════════════════
-- Isolated restore test: prepares an EMPTY LOCAL database to receive the backup.
-- docs/backup-recovery.md, "Isolated restore test". Never staging, never any
-- Supabase project: staging holds synthetic data only, and a real backup holds
-- every player's email and password hash.
--
-- It refuses to run unless the database is named euphoria_restore_test (every
-- Supabase database is named "postgres") and is empty.
--
-- What it adds, all cluster-local and harmless:
--   * the role names Supabase uses, which the backup's owners and grants refer
--     to (production's list, schema capture step 4, 2026-11-29);
--   * the "extensions" schema with pgcrypto and uuid-ossp (a schema-filtered
--     pg_dump never contains CREATE EXTENSION);
--   * the supabase_realtime publication (pg_dump -n never contains publications).
-- Run as a local superuser:
--   psql -h localhost -U postgres -d euphoria_restore_test -v ON_ERROR_STOP=1 -f scripts/backup/restore-test-prep.sql
-- ════════════════════════════════════════════════════════════════════════════

do $$
declare
  r text;
begin
  if current_database() <> 'euphoria_restore_test' then
    raise exception 'Refusing: run this only in a local database named euphoria_restore_test (this is %).', current_database();
  end if;
  if exists (select 1 from pg_namespace where nspname in ('auth', 'supabase_migrations'))
     or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public') then
    raise exception 'Refusing: this database is not empty. Drop it and create it again.';
  end if;
  foreach r in array array['anon', 'authenticated', 'authenticator', 'dashboard_user', 'pgbouncer', 'service_role',
                           'supabase_admin', 'supabase_auth_admin', 'supabase_etl_admin', 'supabase_privileged_role',
                           'supabase_read_only_user', 'supabase_realtime_admin', 'supabase_replication_admin',
                           'supabase_storage_admin'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end
$$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create publication supabase_realtime;
