-- ════════════════════════════════════════════════════════════════════════════
-- APPROVED BY THE OWNER FOR STAGING ONLY (2026-11-29). Not a migration:
-- `supabase db push` and CI never read this folder. It refuses any project with
-- a real account (the guard below), so as written it runs on staging and nowhere
-- else. The production migration and its rollback are prepared in
-- supabase/proposed/production/ and need the owner's separate approval
-- (docs/production-fixes.md).
--
-- The bug (found in the staging browser run, 2026-11-29). On Stripe API
-- 2026-11-18, cancelling in the billing portal sets cancel_at (the period end)
-- and leaves cancel_at_period_end false. admin_find_users() returns only
-- cancel_at_period_end, so Admin → Subscribers showed such a subscriber as
-- "Period ends <date>", as if it would renew. The reader's own account page was
-- fixed in the Worker (commit 4f26710); this is the admin side.
--
-- What it changes: admin_find_users() also returns cancel_at. Everything else
-- is as the manga migration defines it: same arguments, admin-only (42501 for
-- anyone else), SECURITY DEFINER with an empty search_path, the same grants.
-- A Postgres function can't change its result columns in place, so it is
-- dropped and created again inside one transaction.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if to_regprocedure('public.admin_find_users(text, boolean)') is null
     or to_regclass('public.subscriptions') is null then
    raise exception 'Refusing: the manga platform migration is missing, so this is not the expected project.';
  end if;
  -- Staging only: every account must use a reserved test domain. Production has real accounts.
  if exists (select 1 from auth.users
              where email is null or email !~* '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$') then
    raise exception 'Refusing: this project has accounts outside reserved test domains, so it is not staging. Approved for staging only.';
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

commit;
