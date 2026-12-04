-- ============================================================================
-- EUPHORIA admin unlock: three steps to the publishing dashboard (additive)
-- ============================================================================
-- The owner's rule (2026-12-05). Admin access takes three steps, in every
-- session:
--   1. email and password (Supabase Auth);
--   2. the admin's own 7-digit PIN;
--   3. a one-time code emailed to the admin mailbox (the Worker's
--      ADMIN_CODE_EMAIL, admin@euphoriauniverse.com).
-- It replaces the authenticator-app requirement (JWT aal = 'aal2') of
-- 20261126170000_manga_platform.sql.
--
-- Enforcement stays in Postgres. public.is_admin(), which every admin RLS
-- policy and the Worker's admin routes use, is true only while the caller's own
-- Supabase session (the session_id inside the signed access token) has an
-- unlock record that:
--   * belongs to that admin;
--   * was made by steps 2 and 3;
--   * is under 8 hours old;
--   * still matches a live auth.sessions row. Signing out, a password reset or
--     "sign out everywhere" therefore ends it at once.
-- A token from another session never qualifies, because the unlock is bound to
-- that session's id.
--
-- The step functions are for the Worker (service_role) only. Signed-in users
-- can't call them, or read or write these tables.
--   * The PIN is stored as a bcrypt hash (pgcrypto, cost 10). Five wrong PINs
--     in a row lock it for 15 minutes.
--   * A code is stored as the SHA-256 of "<session id>:<code>". It works once,
--     for 10 minutes, with 5 tries, and only in the session that asked for it.
--     A new code replaces the previous one.
--   * At most one code a minute, and ten an hour, per admin.
--
-- Ground rules (as in the manga platform migration):
--   * additive and idempotent;
--   * least privilege;
--   * no protected TCG or site table is touched.
-- Manual rollback: supabase/rollback/20261205130000_admin_unlock_down.sql.
-- Run it BEFORE the blog and manga platform rollbacks.
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ── The PIN ─────────────────────────────────────────────────────────────────
create table if not exists public.admin_pins (
  user_id uuid primary key references public.app_admins (user_id) on delete cascade,
  pin_hash text not null check (pin_hash ~ '^\$2[abxy]\$[0-9]{2}\$'),
  failed_attempts integer not null default 0 check (failed_attempts between 0 and 5),
  locked_until timestamptz,
  set_at timestamptz not null default now()
);

-- ── Emailed codes ───────────────────────────────────────────────────────────
create table if not exists public.admin_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_admins (user_id) on delete cascade,
  session_id uuid not null,
  purpose text not null check (purpose in ('unlock', 'setup')),
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists admin_codes_user_created on public.admin_codes (user_id, created_at desc);

-- ── Unlocked sessions ───────────────────────────────────────────────────────
create table if not exists public.admin_sessions (
  session_id uuid primary key,
  user_id uuid not null references public.app_admins (user_id) on delete cascade,
  unlocked_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists admin_sessions_user on public.admin_sessions (user_id);

alter table public.admin_pins enable row level security;
alter table public.admin_codes enable row level security;
alter table public.admin_sessions enable row level security;
revoke all on table public.admin_pins, public.admin_codes, public.admin_sessions from public, anon, authenticated;
grant all on table public.admin_pins, public.admin_codes, public.admin_sessions to service_role;
-- No policies: only service_role and the SQL editor reach them.

comment on column public.app_admins.mfa_required is
  'Always true: is_admin() needs a session unlocked with the PIN and an emailed code (20261205130000_admin_unlock).';

-- ── is_admin(): an unlocked session, not aal2 ────────────────────────────────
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
    join public.admin_sessions s on s.user_id = a.user_id
    join auth.sessions u on u.id = s.session_id and u.user_id = a.user_id
    where a.user_id = auth.uid()
      and s.session_id = (
        case
          when (auth.jwt() ->> 'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then (auth.jwt() ->> 'session_id')::uuid
        end)
      and s.expires_at > now()
      and (u.not_after is null or u.not_after > now())
  );
$$;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated, service_role;

-- The caller's OWN admin state, for the dashboard's steps. Reveals nothing about
-- anyone else, and never the PIN or a code.
create or replace function public.my_admin_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select
      a.user_id,
      p.user_id is not null as pin_set,
      case when p.locked_until > now() then p.locked_until end as pin_locked_until,
      public.is_admin() as unlocked
    from (select 1) as one
    left join public.app_admins a on a.user_id = auth.uid()
    left join public.admin_pins p on p.user_id = a.user_id
  )
  select jsonb_build_object(
    'is_admin_account', me.user_id is not null,
    'mfa_required', me.user_id is not null,
    'pin_set', coalesce(me.pin_set, false),
    'pin_locked_until', me.pin_locked_until,
    'unlocked_until', case when me.unlocked then (
      select s.expires_at from public.admin_sessions s
      where s.user_id = me.user_id
        and s.session_id::text = lower(coalesce(auth.jwt() ->> 'session_id', ''))
    ) end,
    'is_admin', me.unlocked
  )
  from me;
$$;
revoke all on function public.my_admin_status() from public, anon, authenticated;
grant execute on function public.my_admin_status() to authenticated, service_role;

-- ── The steps (service_role only) ───────────────────────────────────────────

-- Checks a PIN and counts a wrong one. Internal: called by the steps below.
create or replace function public.admin_pin_verify(p_user uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.admin_pins%rowtype;
  v_until timestamptz;
begin
  select * into r from public.admin_pins where user_id = p_user for update;
  if not found then
    return jsonb_build_object('result', 'no_pin');
  end if;
  if r.locked_until is not null and r.locked_until > now() then
    return jsonb_build_object('result', 'locked', 'locked_until', r.locked_until);
  end if;
  if coalesce(p_pin, '') ~ '^[0-9]{7}$' and extensions.crypt(p_pin, r.pin_hash) = r.pin_hash then
    update public.admin_pins set failed_attempts = 0, locked_until = null where user_id = p_user;
    return jsonb_build_object('result', 'ok');
  end if;
  if r.failed_attempts + 1 >= 5 then
    v_until := now() + interval '15 minutes';
    update public.admin_pins set failed_attempts = 0, locked_until = v_until where user_id = p_user;
    return jsonb_build_object('result', 'locked_now', 'locked_until', v_until);
  end if;
  update public.admin_pins set failed_attempts = r.failed_attempts + 1 where user_id = p_user;
  return jsonb_build_object('result', 'wrong', 'attempts_left', 5 - (r.failed_attempts + 1));
end;
$$;

-- Stores a new code for (admin, session, purpose) if the rate limits allow it.
-- Internal: called by admin_unlock_start and admin_setup_start.
create or replace function public.admin_code_store(p_user uuid, p_session uuid, p_purpose text, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last timestamptz;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  select max(created_at) into v_last from public.admin_codes where user_id = p_user;
  if v_last is not null and v_last > now() - interval '60 seconds' then
    return jsonb_build_object('result', 'too_soon',
      'retry_after', ceil(extract(epoch from (v_last + interval '60 seconds' - now())))::int);
  end if;
  if (select count(*) from public.admin_codes where user_id = p_user and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('result', 'too_many');
  end if;
  -- Only the newest code works.
  update public.admin_codes set used_at = now()
  where user_id = p_user and session_id = p_session and purpose = p_purpose and used_at is null;
  delete from public.admin_codes where created_at < now() - interval '1 day';
  insert into public.admin_codes (user_id, session_id, purpose, code_hash, expires_at)
  values (p_user, p_session, p_purpose, p_code_hash, v_expires);
  return jsonb_build_object('result', 'ok', 'expires_at', v_expires);
end;
$$;

-- Common checks: an admin, and a live session of theirs.
create or replace function public.admin_step_guard(p_user uuid, p_session uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (select 1 from public.app_admins where user_id = p_user) then 'not_admin'
    when p_session is null or not exists (
      select 1 from auth.sessions u
      where u.id = p_session and u.user_id = p_user and (u.not_after is null or u.not_after > now())
    ) then 'no_session'
  end;
$$;

-- Step 2 of an unlock: the PIN. When it is right, stores the emailed code the
-- Worker made (only its hash) so the Worker can send it.
create or replace function public.admin_unlock_start(p_user uuid, p_session uuid, p_pin text, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guard text := public.admin_step_guard(p_user, p_session);
  v_pin jsonb;
  v_last timestamptz;
begin
  if v_guard is not null then
    return jsonb_build_object('result', v_guard);
  end if;
  perform 1 from public.app_admins where user_id = p_user for update;
  -- Rate limit before the PIN, so a throttled request never spends an attempt.
  select max(created_at) into v_last from public.admin_codes where user_id = p_user;
  if v_last is not null and v_last > now() - interval '60 seconds' then
    return jsonb_build_object('result', 'too_soon',
      'retry_after', ceil(extract(epoch from (v_last + interval '60 seconds' - now())))::int);
  end if;
  v_pin := public.admin_pin_verify(p_user, p_pin);
  if v_pin ->> 'result' <> 'ok' then
    return v_pin;
  end if;
  return public.admin_code_store(p_user, p_session, 'unlock', p_code_hash);
end;
$$;

-- First-time setup, before any PIN exists: stores an emailed code that will let
-- this session choose the PIN.
create or replace function public.admin_setup_start(p_user uuid, p_session uuid, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guard text := public.admin_step_guard(p_user, p_session);
begin
  if v_guard is not null then
    return jsonb_build_object('result', v_guard);
  end if;
  perform 1 from public.app_admins where user_id = p_user for update;
  if exists (select 1 from public.admin_pins where user_id = p_user) then
    return jsonb_build_object('result', 'pin_exists');
  end if;
  return public.admin_code_store(p_user, p_session, 'setup', p_code_hash);
end;
$$;

-- Step 3: the emailed code. For a setup code, also saves the new PIN. Either
-- way the session is unlocked for 8 hours.
create or replace function public.admin_code_redeem(
  p_user uuid, p_session uuid, p_purpose text, p_code_hash text, p_new_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guard text := public.admin_step_guard(p_user, p_session);
  c public.admin_codes%rowtype;
  v_until timestamptz := now() + interval '8 hours';
begin
  if v_guard is not null then
    return jsonb_build_object('result', v_guard);
  end if;
  if p_purpose not in ('unlock', 'setup') then
    raise exception 'unknown purpose %', p_purpose using errcode = '22023';
  end if;
  if p_purpose = 'setup' and coalesce(p_new_pin, '') !~ '^[0-9]{7}$' then
    return jsonb_build_object('result', 'bad_pin');
  end if;
  select * into c from public.admin_codes
  where user_id = p_user and session_id = p_session and purpose = p_purpose and used_at is null
  order by created_at desc
  limit 1
  for update;
  if not found or c.expires_at <= now() then
    return jsonb_build_object('result', 'expired');
  end if;
  if c.code_hash <> coalesce(p_code_hash, '') then
    if c.attempts + 1 >= 5 then
      update public.admin_codes set attempts = 5, used_at = now() where id = c.id;
      return jsonb_build_object('result', 'too_many');
    end if;
    update public.admin_codes set attempts = c.attempts + 1 where id = c.id;
    return jsonb_build_object('result', 'wrong', 'attempts_left', 5 - (c.attempts + 1));
  end if;
  update public.admin_codes set used_at = now() where id = c.id;
  if p_purpose = 'setup' then
    if exists (select 1 from public.admin_pins where user_id = p_user) then
      return jsonb_build_object('result', 'pin_exists');
    end if;
    insert into public.admin_pins (user_id, pin_hash)
    values (p_user, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)));
  end if;
  delete from public.admin_sessions where expires_at < now();
  insert into public.admin_sessions (session_id, user_id, expires_at)
  values (p_session, p_user, v_until)
  on conflict (session_id) do update
    set unlocked_at = now(), expires_at = excluded.expires_at
    where public.admin_sessions.user_id = excluded.user_id;
  return jsonb_build_object('result', 'ok', 'unlocked_until', v_until);
end;
$$;

-- Changes the PIN from an unlocked session. Ends the admin's other unlocked
-- sessions.
create or replace function public.admin_pin_change(p_user uuid, p_session uuid, p_current text, p_new text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guard text := public.admin_step_guard(p_user, p_session);
  v_pin jsonb;
begin
  if v_guard is not null then
    return jsonb_build_object('result', v_guard);
  end if;
  if not exists (
    select 1 from public.admin_sessions
    where session_id = p_session and user_id = p_user and expires_at > now()
  ) then
    return jsonb_build_object('result', 'not_unlocked');
  end if;
  if coalesce(p_new, '') !~ '^[0-9]{7}$' then
    return jsonb_build_object('result', 'bad_pin');
  end if;
  v_pin := public.admin_pin_verify(p_user, p_current);
  if v_pin ->> 'result' <> 'ok' then
    return v_pin;
  end if;
  update public.admin_pins
  set pin_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), set_at = now(),
      failed_attempts = 0, locked_until = null
  where user_id = p_user;
  delete from public.admin_sessions where user_id = p_user and session_id <> p_session;
  return jsonb_build_object('result', 'ok');
end;
$$;

-- Locks the dashboard again for one session (the Lock button, signing out).
create or replace function public.admin_session_end(p_user uuid, p_session uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  with gone as (
    delete from public.admin_sessions where session_id = p_session and user_id = p_user returning 1
  )
  select jsonb_build_object('result', 'ok', 'ended', (select count(*) from gone) > 0);
$$;

revoke all on function public.admin_pin_verify(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_code_store(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_step_guard(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_unlock_start(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_setup_start(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.admin_code_redeem(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_pin_change(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_session_end(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_unlock_start(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_setup_start(uuid, uuid, text) to service_role;
grant execute on function public.admin_code_redeem(uuid, uuid, text, text, text) to service_role;
grant execute on function public.admin_pin_change(uuid, uuid, text, text) to service_role;
grant execute on function public.admin_session_end(uuid, uuid) to service_role;
-- admin_pin_verify, admin_code_store and admin_step_guard run only inside the steps above.
