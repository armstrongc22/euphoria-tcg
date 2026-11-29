-- ════════════════════════════════════════════════════════════════════════════
-- PRODUCTION MIGRATION, PREPARED, NOT APPLIED. Needs the owner's approval
-- (approved for staging only, 2026-11-29). Procedure: docs/production-fixes.md.
-- On approval it is copied to
-- supabase/migrations/<version>_admin_find_users_cancel_at.sql, with a version
-- after 20261126170000_manga_platform (it changes a function that migration
-- creates); the reviewed push to master then applies it. Rollback:
-- admin_find_users_cancel_at_down.sql.
--
-- The same change as the approved staging file
-- supabase/proposed/admin_find_users_cancel_at.sql, without its staging-only
-- guard. A test proves both leave the same function and grants
-- (packages/core/test/production-fixes.test.ts).
--
-- admin_find_users() also returns cancel_at, so Admin → Subscribers can say
-- "Ends <date>" for a subscription cancelled in the billing portal (Stripe sets
-- cancel_at, not cancel_at_period_end). Until this is applied the page falls
-- back to cancel_at_period_end, as before.
-- ════════════════════════════════════════════════════════════════════════════

do $$
begin
  if to_regprocedure('public.admin_find_users(text, boolean)') is null
     or to_regclass('public.subscriptions') is null then
    raise exception 'Refusing: the manga platform migration is missing, so this is not the expected project.';
  end if;
end
$$;

drop function public.admin_find_users(text, boolean);

create function public.admin_find_users(p_query text, p_livemode boolean)
returns table (
  user_id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz,
  email_verified boolean, subscription_status text, current_period_end timestamptz,
  cancel_at_period_end boolean, cancel_at timestamptz, has_active_grant boolean)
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
           s.status, s.current_period_end, coalesce(s.cancel_at_period_end, false), s.cancel_at,
           exists (select 1 from public.access_grants g
                    where g.user_id = u.id and g.revoked_at is null and g.starts_at <= now()
                      and (g.ends_at is null or g.ends_at > now()))
      from auth.users u
      left join public.reader_accounts r on r.user_id = u.id
      left join lateral (
        select s2.status, s2.current_period_end, s2.cancel_at_period_end, s2.cancel_at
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
