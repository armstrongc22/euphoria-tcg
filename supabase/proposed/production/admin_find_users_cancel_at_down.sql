-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for supabase/proposed/production/admin_find_users_cancel_at.sql
-- (once applied as supabase/migrations/<version>_admin_find_users_cancel_at.sql).
--
-- NOT a migration. Run it by hand only if the new function misbehaves. It puts
-- back admin_find_users() exactly as 20261126170000_manga_platform.sql defines
-- it (without cancel_at); Admin → Subscribers then falls back to
-- cancel_at_period_end. It deletes no data. A test proves the result equals the
-- state before the fix (packages/core/test/production-fixes.test.ts).
--
-- Safety: refuses unless you first run, in the same session:
--   set euphoria.confirm_admin_find_users_rollback = 'yes';
-- Afterwards mark the migration reverted so it can be applied again later:
--   supabase migration repair --status reverted <version>
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_admin_find_users_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back admin_find_users: run  set euphoria.confirm_admin_find_users_rollback = ''yes'';  first';
  end if;
end
$$;

drop function public.admin_find_users(text, boolean);

create function public.admin_find_users(p_query text, p_livemode boolean)
returns table (
  user_id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz,
  email_verified boolean, subscription_status text, current_period_end timestamptz,
  cancel_at_period_end boolean, has_active_grant boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return query
    select u.id, u.email::text, u.created_at, u.last_sign_in_at,
           (r.email_verified_at is not null and lower(coalesce(r.verified_email, '')) = lower(coalesce(u.email::text, ''))),
           s.status, s.current_period_end, coalesce(s.cancel_at_period_end, false),
           exists (select 1 from public.access_grants g
                    where g.user_id = u.id and g.revoked_at is null and g.starts_at <= now()
                      and (g.ends_at is null or g.ends_at > now()))
      from auth.users u
      left join public.reader_accounts r on r.user_id = u.id
      left join lateral (
        select s2.status, s2.current_period_end, s2.cancel_at_period_end
          from public.subscriptions s2
         where s2.user_id = u.id and s2.livemode = p_livemode
         order by s2.updated_at desc limit 1) s on true
     where p_query is null or p_query = ''
        or u.email::text ilike '%' || replace(replace(p_query, '%', '\%'), '_', '\_') || '%'
        or u.id::text = p_query
     order by u.created_at desc
     limit 50;
end;
$$;
revoke all on function public.admin_find_users(text, boolean) from public, anon, authenticated;
grant execute on function public.admin_find_users(text, boolean) to authenticated, service_role;

commit;
