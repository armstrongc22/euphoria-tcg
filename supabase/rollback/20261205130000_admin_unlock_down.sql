-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for supabase/migrations/20261205130000_admin_unlock.sql
--
-- NOT a migration. This folder is never read by `supabase db push` or CI.
-- Run it by hand (SQL editor or psql) only as a last resort. Run it BEFORE the
-- blog and manga platform rollbacks, because its tables reference
-- public.app_admins.
--
-- What it does:
--   * puts public.is_admin() and public.my_admin_status() back to the manga
--     platform's definitions (20261126170000). Admin access then needs an
--     authenticator-app session (JWT aal2) again;
--   * drops the step functions (admin_unlock_start, admin_setup_start,
--     admin_code_redeem, admin_pin_change, admin_session_end, admin_pin_verify,
--     admin_code_store and admin_step_guard);
--   * drops public.admin_pins, public.admin_codes and public.admin_sessions,
--     which permanently deletes every admin PIN, code and unlocked session.
-- The pgcrypto extension stays: Supabase installs it in every project.
--
-- It never touches the manga catalogue, the blog, billing, reader accounts,
-- app_admins rows, the TCG or site tables, or auth.*.
--
-- Safety: it refuses to run unless you first execute, in the same session:
--   set euphoria.confirm_admin_unlock_rollback = 'yes';
-- Everything happens in one transaction. The tables are dropped WITHOUT
-- CASCADE, so if anything unexpected depends on them it fails and changes
-- nothing. After a rollback, remove the version from the remote migration
-- history (supabase migration repair --status reverted 20261205130000) before
-- it can be re-applied.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_admin_unlock_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back the admin unlock: run  set euphoria.confirm_admin_unlock_rollback = ''yes'';  first.';
  end if;
end $$;

-- The manga platform's definitions (20261126170000_manga_platform.sql).
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.app_admins a
    where a.user_id = auth.uid()
      and (not a.mfa_required or coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
  );
$$;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated, service_role;

create or replace function public.my_admin_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'is_admin_account', a.user_id is not null,
    'mfa_required', coalesce(a.mfa_required, false),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'),
    'is_admin', public.is_admin()
  )
  from (select 1) as one
  left join public.app_admins a on a.user_id = auth.uid();
$$;
revoke all on function public.my_admin_status() from public, anon, authenticated;
grant execute on function public.my_admin_status() to authenticated, service_role;

comment on column public.app_admins.mfa_required is null;

drop function if exists public.admin_unlock_start(uuid, uuid, text, text);
drop function if exists public.admin_setup_start(uuid, uuid, text);
drop function if exists public.admin_code_redeem(uuid, uuid, text, text, text);
drop function if exists public.admin_pin_change(uuid, uuid, text, text);
drop function if exists public.admin_session_end(uuid, uuid);
drop function if exists public.admin_code_store(uuid, uuid, text, text);
drop function if exists public.admin_pin_verify(uuid, text);
drop function if exists public.admin_step_guard(uuid, uuid);

drop table if exists public.admin_sessions;
drop table if exists public.admin_codes;
drop table if exists public.admin_pins;

commit;
