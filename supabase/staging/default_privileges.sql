-- ════════════════════════════════════════════════════════════════════════════
-- STAGING ONLY: give a NEW Supabase project the classic default privileges that
-- production was created with. Run it FIRST, before tcg_baseline.sql
-- (docs/staging.md, step 3).
--
-- Why. Projects created recently are "secure by default": in schema public a new
-- table grants anon, authenticated and service_role only TRUNCATE, REFERENCES and
-- TRIGGER, and a new function or sequence grants them nothing. Production was
-- created with Supabase's classic defaults (GRANT ALL to the three roles), and
-- some migrations rely on them, with no GRANT of their own: the PvP tables,
-- feedback_reports, analytics_events_id_seq, touch_updated_at() and three of the
-- manga migration's server functions. On staging (2026-11-29) the schema capture
-- differed from production's in exactly those grants until this was applied.
--
-- NOT a migration. Production already has these defaults and must not be
-- touched: the guard refuses any project with an account outside the reserved
-- test domains.
--
-- Order. Run it before the baseline and migrations, so they get production's
-- grants as they are created. If they already ran on a secure-by-default
-- project, run it anyway: block 2 then repairs the grants those defaults should
-- have given. It never undoes an approved fix:
--   * if the classic defaults were already in place, block 2 is skipped
--     (everything created since has its grants already), so a second run, or a
--     run on today's staging, changes nothing;
--   * if the approved tcg_tables_read_only_for_service_role.sql already ran
--     on a project that never had these defaults, it refuses: the repair can't
--     tell a missing default from that fix's revokes. Then run this file first
--     on a fresh project, as docs/staging.md says;
--   * a table is only granted to a role that cannot even SELECT it, and a
--     sequence only to a role without USAGE.
-- Proof: packages/core/test/staging-default-privileges.test.ts.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
declare
  had_defaults boolean;
  t record;
  r text;
begin
  if exists (select 1 from auth.users
              where email is null or email !~* '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$') then
    raise exception 'Refusing: this project has accounts outside reserved test domains, so it is not a new staging project.';
  end if;

  select exists (
    select 1 from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
       and d.defaclobjtype = 'r' and a.grantee = 'service_role'::regrole and a.privilege_type = 'SELECT'
  ) into had_defaults;

  -- 1. The defaults production has (new tables, functions and sequences in public).
  alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;

  if had_defaults then
    raise notice 'The classic default privileges were already in place: nothing to repair.';
    return;
  end if;

  -- 2. Repair: every object whose grants come from the defaults alone (the test lists them).
  if to_regclass('public.profiles') is not null
     and not has_table_privilege('service_role', 'public.profiles', 'INSERT') then
    raise exception 'Refusing the repair: the approved service_role read-only fix is already applied, so it can''t tell a missing default from that fix''s revokes. Run this file before the approved fixes (docs/staging.md, step 3).';
  end if;
  for t in select * from (values
      ('pvp_rooms',        array['anon', 'authenticated', 'service_role']),
      ('pvp_matches',      array['anon', 'authenticated', 'service_role']),
      ('feedback_reports', array['service_role'])) v(tbl, roles)
  loop
    continue when to_regclass('public.' || t.tbl) is null;
    foreach r in array t.roles loop
      if not has_table_privilege(r, 'public.' || t.tbl, 'SELECT') then
        execute format('grant all on table public.%I to %I', t.tbl, r);
      end if;
    end loop;
  end loop;

  if to_regclass('public.analytics_events_id_seq') is not null then
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if not has_sequence_privilege(r, 'public.analytics_events_id_seq', 'USAGE') then
        execute format('grant all on sequence public.analytics_events_id_seq to %I', r);
      end if;
    end loop;
  end if;

  -- No approved fix revokes EXECUTE on these, so they are granted as the defaults would have.
  if to_regprocedure('public.touch_updated_at()') is not null then
    grant execute on function public.touch_updated_at() to anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.manga_touch_updated_at()') is not null then
    grant execute on function public.manga_touch_updated_at() to service_role;
  end if;
  if to_regprocedure('public.manga_sync_page_count()') is not null then
    grant execute on function public.manga_sync_page_count() to service_role;
  end if;
  if to_regprocedure('public.verified_user_for_email(text)') is not null then
    grant execute on function public.verified_user_for_email(text) to service_role;
  end if;
end
$$;

commit;
