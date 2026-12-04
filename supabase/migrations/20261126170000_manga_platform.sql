-- ============================================================================
-- EUPHORIA Premium — manga publishing platform (additive, ENGINE_LOCK-safe)
-- ============================================================================
-- Adds reader accounts, admin role, Stripe billing mirror, entitlement checks,
-- the manga catalogue (series / volumes / arcs / chapters / pages / media),
-- reading progress + bookmarks, configurable site messaging, a production
-- roadmap, and first-party analytics events.
--
-- Ground rules honoured here (see docs/supabase-migrations.md, ENGINE_LOCK §4):
--   * Purely ADDITIVE. No protected table (profiles, match_history, owned_cards,
--     reward_events, active_decks, feedback_reports) and not interest_signups
--     (the Founder List) is created, altered, or referenced.
--   * Idempotent: create … if not exists, create or replace, drop policy if
--     exists + create, revoke + grant. Safe to re-run.
--   * Least privilege: Supabase grants new public tables/functions broadly by
--     default, so every object below REVOKEs first and then grants exactly what
--     the client needs. Server-only data (Stripe mirror, verification tokens,
--     event ledger) has no anon/authenticated grants at all; the Cloudflare
--     Worker reaches it with the service_role key, which never leaves the Worker.
--   * Admin is NOT a profile flag. It is a row in app_admins, writable only from
--     the Supabase SQL editor / service_role, and (by default) also requires an
--     MFA-verified session (aal2).
--   * Premium page access is never decided by RLS on page rows: page rows are
--     admin-only, and readers receive short-lived signed media URLs from the
--     Worker after an entitlement check (has_premium_access, service_role only).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Shared helper: keep updated_at current on UPDATE.
-- ----------------------------------------------------------------------------
create or replace function public.manga_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.manga_touch_updated_at() from public, anon, authenticated;

-- ============================================================================
-- A. Administrators
-- ============================================================================
create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- Always true: an admin must be in an MFA-verified session (JWT aal =
  -- 'aal2') for is_admin() to return true, in every environment. Admin writes
  -- go straight to Postgres under RLS, so there is no other place to enforce
  -- it, and an opt-out that exists for testing is an opt-out in production.
  -- Supabase's TOTP MFA is free on every plan, staging and local included.
  mfa_required boolean not null default true check (mfa_required),
  note text check (note is null or char_length(note) <= 200),
  granted_at timestamptz not null default now()
);
alter table public.app_admins enable row level security;
revoke all on table public.app_admins from anon, authenticated;
grant all on table public.app_admins to service_role;
-- No policies: nobody but service_role / the SQL editor can read or write it.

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

-- Lets the signed-in user learn only their OWN admin status (so the dashboard
-- can prompt for MFA). Reveals nothing about anyone else.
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

-- ============================================================================
-- B. Reader accounts + email verification
-- ============================================================================
-- Email confirmation stays OFF project-wide (ENGINE_LOCK §4 beta behaviour), so
-- the manga platform verifies ownership itself: the Worker emails a one-time
-- link and records the verified address here. Checkout requires it.
create table if not exists public.reader_accounts (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 40),
  view_mode text not null default 'auto' check (view_mode in ('auto', 'vertical', 'paged')),
  reading_direction text not null default 'auto' check (reading_direction in ('auto', 'rtl', 'ltr')),
  mature_ack_at timestamptz,
  notify_new_chapters boolean not null default false,
  notify_news boolean not null default false,
  -- Server-written only (no client column grant):
  email_verified_at timestamptz,
  verified_email text check (verified_email is null or char_length(verified_email) <= 320),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists reader_accounts_touch on public.reader_accounts;
create trigger reader_accounts_touch before update on public.reader_accounts
  for each row execute function public.manga_touch_updated_at();

alter table public.reader_accounts enable row level security;
revoke all on table public.reader_accounts from anon, authenticated;
grant select on table public.reader_accounts to authenticated;
grant insert (user_id, display_name, view_mode, reading_direction, mature_ack_at,
              notify_new_chapters, notify_news)
  on table public.reader_accounts to authenticated;
grant update (display_name, view_mode, reading_direction, mature_ack_at,
              notify_new_chapters, notify_news)
  on table public.reader_accounts to authenticated;
grant all on table public.reader_accounts to service_role;

drop policy if exists reader_accounts_select_own on public.reader_accounts;
create policy reader_accounts_select_own on public.reader_accounts
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists reader_accounts_insert_own on public.reader_accounts;
create policy reader_accounts_insert_own on public.reader_accounts
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists reader_accounts_update_own on public.reader_accounts;
create policy reader_accounts_update_own on public.reader_accounts
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create table if not exists public.email_verification_tokens (
  -- SHA-256 hex of the random token; the raw token only ever exists in the email.
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null check (char_length(email) between 3 and 320),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists email_verification_tokens_user_idx
  on public.email_verification_tokens (user_id, created_at desc);
alter table public.email_verification_tokens enable row level security;
revoke all on table public.email_verification_tokens from anon, authenticated;
grant all on table public.email_verification_tokens to service_role;

-- Atomically consumes a token and marks the account verified. service_role only.
-- p_user_id is the signed-in account pressing "Confirm". It must be the
-- account that asked for the link: otherwise anyone could register someone
-- else's address, wait for the owner to click the email, and take over both
-- the verification and any grants waiting for that address. A mismatch leaves
-- the token unspent.
drop function if exists public.consume_email_verification(text);
create or replace function public.consume_email_verification(p_token_hash text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'wrong_account');
  end if;
  if exists (select 1 from public.email_verification_tokens v
              where v.token_hash = p_token_hash and v.used_at is null and v.expires_at > now()
                and v.user_id <> p_user_id) then
    return jsonb_build_object('ok', false, 'reason', 'wrong_account');
  end if;

  update public.email_verification_tokens
     set used_at = now()
   where token_hash = p_token_hash
     and user_id = p_user_id
     and used_at is null
     and expires_at > now()
  returning user_id, email into t;

  if t.user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_or_expired');
  end if;

  insert into public.reader_accounts (user_id, email_verified_at, verified_email)
  values (t.user_id, now(), lower(t.email))
  on conflict (user_id) do update
    set email_verified_at = excluded.email_verified_at,
        verified_email = excluded.verified_email;

  -- Grants waiting for this address (gifts, founding members, imported
  -- subscribers) now belong to the reader who proved they own it. Defined in
  -- section D; plpgsql resolves the table when this runs, not when it's created.
  update public.access_grants
     set user_id = t.user_id, claimed_at = now()
   where user_id is null
     and email = lower(t.email)
     and revoked_at is null;

  return jsonb_build_object('ok', true, 'user_id', t.user_id, 'email', lower(t.email));
end;
$$;
revoke all on function public.consume_email_verification(text, uuid) from public, anon, authenticated;
grant execute on function public.consume_email_verification(text, uuid) to service_role;

-- ============================================================================
-- C. Billing — a read-only mirror of Stripe, written only by the Worker
-- ============================================================================
create table if not exists public.billing_customers (
  user_id uuid not null references auth.users (id) on delete cascade,
  livemode boolean not null,
  stripe_customer_id text not null unique check (stripe_customer_id like 'cus\_%'),
  created_at timestamptz not null default now(),
  primary key (user_id, livemode)
);
alter table public.billing_customers enable row level security;
revoke all on table public.billing_customers from anon, authenticated;
grant select on table public.billing_customers to authenticated;
grant all on table public.billing_customers to service_role;
drop policy if exists billing_customers_select_own on public.billing_customers;
create policy billing_customers_select_own on public.billing_customers
  for select to authenticated using (user_id = (select auth.uid()));

create table if not exists public.subscriptions (
  stripe_subscription_id text primary key check (stripe_subscription_id like 'sub\_%'),
  user_id uuid not null references auth.users (id) on delete cascade,
  stripe_customer_id text not null,
  livemode boolean not null,
  status text not null check (status in (
    'incomplete', 'incomplete_expired', 'trialing', 'active',
    'past_due', 'canceled', 'unpaid', 'paused')),
  price_id text,
  product_id text,
  unit_amount integer,
  currency text,
  billing_interval text check (billing_interval is null or billing_interval in ('day', 'week', 'month', 'year')),
  interval_count integer,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancel_at timestamptz,
  canceled_at timestamptz,
  ended_at timestamptz,
  trial_end timestamptz,
  stripe_created_at timestamptz,
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_user_idx on public.subscriptions (user_id, livemode);
create index if not exists subscriptions_status_idx on public.subscriptions (status, livemode);
drop trigger if exists subscriptions_touch on public.subscriptions;
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function public.manga_touch_updated_at();
alter table public.subscriptions enable row level security;
revoke all on table public.subscriptions from anon, authenticated;
grant select on table public.subscriptions to authenticated;
grant all on table public.subscriptions to service_role;
drop policy if exists subscriptions_select_own on public.subscriptions;
create policy subscriptions_select_own on public.subscriptions
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

create table if not exists public.billing_invoices (
  stripe_invoice_id text primary key check (stripe_invoice_id like 'in\_%'),
  user_id uuid references auth.users (id) on delete set null,
  stripe_customer_id text not null,
  stripe_subscription_id text,
  livemode boolean not null,
  status text,
  billing_reason text,
  currency text not null,
  amount_due integer not null default 0,
  amount_paid integer not null default 0,
  total integer not null default 0,
  tax integer,
  period_start timestamptz,
  period_end timestamptz,
  paid_at timestamptz,
  hosted_invoice_url text,
  stripe_created_at timestamptz,
  -- The buyer's billing-address country (Stripe invoice customer_address), when provided.
  billing_country text check (billing_country is null or billing_country ~ '^[A-Z]{2}$'),
  -- Set by the Worker when a person should look at the invoice, e.g. a billing
  -- country outside premium_countries ('billing_country_not_offered'). Never acted on automatically.
  review_reason text check (review_reason is null or char_length(review_reason) <= 60),
  updated_at timestamptz not null default now()
);
create index if not exists billing_invoices_user_idx on public.billing_invoices (user_id);
create index if not exists billing_invoices_review_idx on public.billing_invoices (livemode, paid_at)
  where review_reason is not null;
create index if not exists billing_invoices_paid_idx on public.billing_invoices (livemode, paid_at);
alter table public.billing_invoices enable row level security;
revoke all on table public.billing_invoices from anon, authenticated;
grant select on table public.billing_invoices to authenticated;
grant all on table public.billing_invoices to service_role;
drop policy if exists billing_invoices_select on public.billing_invoices;
create policy billing_invoices_select on public.billing_invoices
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

create table if not exists public.billing_refunds (
  stripe_refund_id text primary key,
  stripe_charge_id text,
  stripe_customer_id text,
  user_id uuid references auth.users (id) on delete set null,
  livemode boolean not null,
  amount integer not null,
  currency text not null,
  status text,
  reason text,
  stripe_created_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists billing_refunds_created_idx on public.billing_refunds (livemode, stripe_created_at);
alter table public.billing_refunds enable row level security;
revoke all on table public.billing_refunds from anon, authenticated;
grant select on table public.billing_refunds to authenticated;
grant all on table public.billing_refunds to service_role;
drop policy if exists billing_refunds_admin_select on public.billing_refunds;
create policy billing_refunds_admin_select on public.billing_refunds
  for select to authenticated using (public.is_admin());

create table if not exists public.billing_disputes (
  stripe_dispute_id text primary key,
  stripe_charge_id text,
  stripe_customer_id text,
  user_id uuid references auth.users (id) on delete set null,
  livemode boolean not null,
  amount integer not null,
  currency text not null,
  status text,
  reason text,
  stripe_created_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.billing_disputes enable row level security;
revoke all on table public.billing_disputes from anon, authenticated;
grant select on table public.billing_disputes to authenticated;
grant all on table public.billing_disputes to service_role;
drop policy if exists billing_disputes_admin_select on public.billing_disputes;
create policy billing_disputes_admin_select on public.billing_disputes
  for select to authenticated using (public.is_admin());

-- Webhook idempotency ledger. One row per Stripe event id.
create table if not exists public.stripe_events (
  event_id text primary key check (event_id like 'evt\_%'),
  type text not null,
  livemode boolean not null,
  stripe_created_at timestamptz,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 1,
  last_error text
);
alter table public.stripe_events enable row level security;
revoke all on table public.stripe_events from anon, authenticated;
grant all on table public.stripe_events to service_role;

-- Records delivery of an event; returns true when it still needs processing
-- (first delivery, or a retry of a delivery that previously failed).
create or replace function public.stripe_event_begin(
  p_event_id text, p_type text, p_livemode boolean, p_created timestamptz)
returns boolean
language sql
security definer
set search_path = ''
as $$
  insert into public.stripe_events (event_id, type, livemode, stripe_created_at)
  values (p_event_id, p_type, p_livemode, p_created)
  on conflict (event_id) do update
    set attempts = public.stripe_events.attempts + 1
  returning processed_at is null;
$$;
revoke all on function public.stripe_event_begin(text, text, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.stripe_event_begin(text, text, boolean, timestamptz) to service_role;

create or replace function public.stripe_event_finish(p_event_id text, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.stripe_events
     set processed_at = case when p_error is null then now() else null end,
         last_error = left(p_error, 2000)
   where event_id = p_event_id;
$$;
revoke all on function public.stripe_event_finish(text, text) from public, anon, authenticated;
grant execute on function public.stripe_event_finish(text, text) to service_role;

-- ============================================================================
-- D. Premium outside Stripe + the entitlement decision
-- ============================================================================
-- An access grant unlocks Premium from starts_at until ends_at (NULL = no end):
-- complimentary access, a gifted subscription, a founding membership, or a
-- subscriber migrated from Substack (who keeps the time already paid for there).
-- A grant names a reader (user_id) or, for someone without an account yet, an
-- email address. An email-only grant unlocks nothing until an account verifies
-- that address (consume_email_verification claims it), so typing someone's
-- address at sign-up is never enough to take their grant.
create table if not exists public.access_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  email text check (email is null or (email = lower(email) and char_length(email) between 3 and 320)),
  kind text not null default 'complimentary'
    check (kind in ('complimentary', 'gift', 'founding_member', 'substack_migration')),
  reason text not null check (char_length(reason) between 1 and 200),
  -- External id (Substack subscriber, gift order…) so imports are idempotent; unique per kind.
  reference text check (reference is null or char_length(reference) between 1 and 200),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  granted_by uuid default auth.uid() references auth.users (id) on delete set null,
  claimed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint access_grants_window check (ends_at is null or ends_at > starts_at),
  constraint access_grants_target check (user_id is not null or email is not null)
);
create index if not exists access_grants_user_idx on public.access_grants (user_id);
create index if not exists access_grants_waiting_idx on public.access_grants (email) where user_id is null;
create unique index if not exists access_grants_reference_key
  on public.access_grants (kind, reference) where reference is not null;
alter table public.access_grants enable row level security;
revoke all on table public.access_grants from anon, authenticated;
grant select, insert, update on table public.access_grants to authenticated;
grant all on table public.access_grants to service_role;
drop policy if exists access_grants_select on public.access_grants;
create policy access_grants_select on public.access_grants
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());
drop policy if exists access_grants_admin_insert on public.access_grants;
create policy access_grants_admin_insert on public.access_grants
  for insert to authenticated with check (public.is_admin());
drop policy if exists access_grants_admin_update on public.access_grants;
create policy access_grants_admin_update on public.access_grants
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- THE entitlement decision. service_role only (the Worker), so nobody can probe
-- another user's subscription status. p_livemode keeps Stripe test-mode rows
-- from ever granting access in a live deployment (and vice versa).
-- Access holds while:
--   * a subscription is active/trialing and its period hasn't lapsed beyond the
--     grace window (protects against a missed webhook; reconciliation repairs);
--   * a subscription is past_due but still inside the grace window;
--   * an un-revoked complimentary grant covers now().
create or replace function public.has_premium_access(
  p_user uuid, p_livemode boolean, p_grace_days integer default 7)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user is not null and (
    exists (
      select 1 from public.subscriptions s
      where s.user_id = p_user
        and s.livemode = p_livemode
        and s.status in ('active', 'trialing', 'past_due')
        and (s.current_period_end is null
             or s.current_period_end + make_interval(days => greatest(p_grace_days, 0)) > now())
        and (s.status <> 'past_due' or s.current_period_end is not null)
    )
    or exists (
      select 1 from public.access_grants g
      where g.user_id = p_user
        and g.revoked_at is null
        and g.starts_at <= now()
        and (g.ends_at is null or g.ends_at > now())
    )
  );
$$;
revoke all on function public.has_premium_access(uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.has_premium_access(uuid, boolean, integer) to service_role;

-- What a reader's grants cover right now: the longest-lasting grant in force
-- (ends_at NULL = no end). The Worker uses it to start a paid subscription only
-- when free access ends, and to show the reader what they have. service_role only.
create or replace function public.active_access_grant(p_user uuid)
returns table (kind text, ends_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select g.kind, g.ends_at
    from public.access_grants g
   where g.user_id = p_user
     and g.revoked_at is null
     and g.starts_at <= now()
     and (g.ends_at is null or g.ends_at > now())
   order by g.ends_at desc nulls first
   limit 1;
$$;
revoke all on function public.active_access_grant(uuid) from public, anon, authenticated;
grant execute on function public.active_access_grant(uuid) to service_role;

-- The account whose CURRENT email is this address and has verified it, if any.
-- Internal helper for the admin grant functions (no client grant).
create or replace function public.verified_user_for_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.user_id
    from public.reader_accounts r
    join auth.users u on u.id = r.user_id
   where r.email_verified_at is not null
     and lower(r.verified_email) = lower(trim(p_email))
     and lower(u.email::text) = lower(trim(p_email))
   limit 1;
$$;
revoke all on function public.verified_user_for_email(text) from public, anon, authenticated;

-- Admin: grant Premium to an email address. If an account has verified that
-- address the grant is theirs at once; otherwise it waits until one does.
create or replace function public.admin_grant_access(
  p_email text,
  p_kind text,
  p_reason text,
  p_ends_at timestamptz default null,
  p_reference text default null)
returns public.access_grants
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_user uuid;
  g public.access_grants;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  v_user := public.verified_user_for_email(v_email);
  insert into public.access_grants (user_id, email, kind, reason, reference, ends_at, granted_by, claimed_at)
  values (v_user, v_email, p_kind, p_reason, nullif(trim(p_reference), ''), p_ends_at, auth.uid(),
          case when v_user is not null then now() end)
  returning * into g;
  return g;
end;
$$;
revoke all on function public.admin_grant_access(text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.admin_grant_access(text, text, text, timestamptz, text) to authenticated, service_role;

-- Admin: bulk grants (a Substack export, a list of founding members or gift
-- recipients). p_rows is a JSON array of {email, ends_at?, reference?}. Each
-- row's reference defaults to its email, so importing the same list again
-- updates end dates instead of duplicating (revoked grants stay revoked).
-- Bad rows are reported, never fatal. At most 5000 rows per call.
create or replace function public.admin_import_grants(p_kind text, p_reason text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
  i integer := 0;
  v_email text;
  v_ref text;
  v_ends timestamptz;
  v_user uuid;
  v_id uuid;
  v_created boolean;
  n_created integer := 0;
  n_updated integer := 0;
  n_linked integer := 0;
  problems jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 5000 then
    raise exception 'rows must be a JSON array of at most 5000 entries' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_email := lower(trim(coalesce(r->>'email', '')));
    if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      problems := problems || jsonb_build_object('row', i, 'error', 'invalid email');
      continue;
    end if;
    begin
      v_ends := nullif(trim(coalesce(r->>'ends_at', '')), '')::timestamptz;
    exception when others then
      problems := problems || jsonb_build_object('row', i, 'error', 'invalid end date');
      continue;
    end;
    if v_ends is not null and v_ends <= now() then
      problems := problems || jsonb_build_object('row', i, 'error', 'end date has passed');
      continue;
    end if;
    v_ref := left(coalesce(nullif(trim(r->>'reference'), ''), v_email), 200);
    v_user := public.verified_user_for_email(v_email);
    v_id := null;
    insert into public.access_grants as g
      (user_id, email, kind, reason, reference, ends_at, granted_by, claimed_at)
    values (v_user, v_email, p_kind, p_reason, v_ref, v_ends, auth.uid(),
            case when v_user is not null then now() end)
    on conflict (kind, reference) where reference is not null
    do update set ends_at = excluded.ends_at,
                  email = excluded.email,
                  reason = excluded.reason,
                  user_id = coalesce(g.user_id, excluded.user_id),
                  claimed_at = coalesce(g.claimed_at, excluded.claimed_at)
       where g.revoked_at is null
    returning id, (xmax = 0) into v_id, v_created;
    if v_id is null then
      problems := problems || jsonb_build_object('row', i, 'error', 'revoked earlier; not restored');
      continue;
    end if;
    if v_created then n_created := n_created + 1; else n_updated := n_updated + 1; end if;
    if v_user is not null then n_linked := n_linked + 1; end if;
  end loop;
  return jsonb_build_object('created', n_created, 'updated', n_updated,
                            'linked', n_linked, 'problems', problems);
end;
$$;
revoke all on function public.admin_import_grants(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_import_grants(text, text, jsonb) to authenticated, service_role;

-- ============================================================================
-- E. Content: media, series, volumes, arcs, chapters, pages
-- ============================================================================
create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('cover', 'page', 'artwork')),
  r2_key text not null unique check (char_length(r2_key) between 1 and 300),
  content_type text not null check (content_type in ('image/webp', 'image/jpeg', 'image/png', 'image/avif')),
  bytes integer not null check (bytes > 0 and bytes <= 52428800),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  original_filename text check (original_filename is null or char_length(original_filename) <= 255),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.media_assets enable row level security;
revoke all on table public.media_assets from anon, authenticated;
grant select, insert, update, delete on table public.media_assets to authenticated;
grant all on table public.media_assets to service_role;
drop policy if exists media_assets_admin_all on public.media_assets;
create policy media_assets_admin_all on public.media_assets
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table if not exists public.manga_series (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title text not null check (char_length(title) between 1 and 120),
  synopsis text check (synopsis is null or char_length(synopsis) <= 4000),
  default_reading_direction text not null default 'rtl' check (default_reading_direction in ('rtl', 'ltr')),
  default_view_mode text not null default 'paged' check (default_view_mode in ('vertical', 'paged')),
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.manga_volumes (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.manga_series (id) on delete cascade,
  number integer not null check (number > 0),
  title text check (title is null or char_length(title) <= 160),
  synopsis text check (synopsis is null or char_length(synopsis) <= 4000),
  cover_asset_id uuid references public.media_assets (id) on delete set null,
  amazon_url text check (amazon_url is null or (amazon_url ~ '^https://' and char_length(amazon_url) <= 500)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (series_id, number)
);

create table if not exists public.manga_arcs (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.manga_series (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title text not null check (char_length(title) between 1 and 160),
  description text check (description is null or char_length(description) <= 4000),
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (series_id, slug)
);

create table if not exists public.manga_chapters (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.manga_series (id) on delete restrict,
  volume_id uuid references public.manga_volumes (id) on delete set null,
  arc_id uuid references public.manga_arcs (id) on delete set null,
  number numeric(7, 2) not null check (number >= 0),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 120),
  title text not null check (char_length(title) between 1 and 160),
  summary text check (summary is null or char_length(summary) <= 300),
  synopsis text check (synopsis is null or char_length(synopsis) <= 4000),
  cover_asset_id uuid references public.media_assets (id) on delete set null,
  -- 'scheduled' is not a status: it is status = 'published' with a future
  -- publish_at. Visibility is computed at read time, so releases need no cron.
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  publish_at timestamptz,
  -- Fail closed: a new chapter is premium until deliberately made free.
  access_level text not null default 'premium' check (access_level in ('free', 'premium')),
  free_from timestamptz,
  preview_pages integer not null default 3 check (preview_pages between 0 and 100),
  mature boolean not null default false,
  content_warning text check (content_warning is null or char_length(content_warning) <= 300),
  reading_direction text check (reading_direction is null or reading_direction in ('rtl', 'ltr')),
  view_mode text check (view_mode is null or view_mode in ('vertical', 'paged')),
  amazon_url text check (amazon_url is null or (amazon_url ~ '^https://' and char_length(amazon_url) <= 500)),
  featured boolean not null default false,
  announce boolean not null default true,
  page_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint manga_chapters_publish_at_required check (status <> 'published' or publish_at is not null)
);
create unique index if not exists manga_chapters_number_unique
  on public.manga_chapters (series_id, number) where status <> 'archived';
create index if not exists manga_chapters_release_idx
  on public.manga_chapters (status, publish_at);

create table if not exists public.manga_chapter_pages (
  id uuid primary key default gen_random_uuid(),
  chapter_id uuid not null references public.manga_chapters (id) on delete cascade,
  position integer not null check (position >= 1),
  asset_id uuid not null references public.media_assets (id) on delete restrict,
  is_spread boolean not null default false,
  alt_text text check (alt_text is null or char_length(alt_text) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint manga_chapter_pages_position_unique unique (chapter_id, position)
    deferrable initially immediate
);
create index if not exists manga_chapter_pages_asset_idx on public.manga_chapter_pages (asset_id);

do $$
declare t text;
begin
  foreach t in array array['manga_series', 'manga_volumes', 'manga_arcs',
                           'manga_chapters', 'manga_chapter_pages']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I
                    for each row execute function public.manga_touch_updated_at()',
                   t || '_touch', t);
  end loop;
end
$$;

-- Keep manga_chapters.page_count in step with its pages.
create or replace function public.manga_sync_page_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    update public.manga_chapters c
       set page_count = (select count(*) from public.manga_chapter_pages p where p.chapter_id = c.id)
     where c.id = new.chapter_id;
  end if;
  if tg_op in ('DELETE', 'UPDATE') then
    update public.manga_chapters c
       set page_count = (select count(*) from public.manga_chapter_pages p where p.chapter_id = c.id)
     where c.id = old.chapter_id;
  end if;
  return null;
end;
$$;
revoke all on function public.manga_sync_page_count() from public, anon, authenticated;
drop trigger if exists manga_chapter_pages_count on public.manga_chapter_pages;
create trigger manga_chapter_pages_count
  after insert or delete or update of chapter_id on public.manga_chapter_pages
  for each row execute function public.manga_sync_page_count();

-- Catalogue structure: public read, admin write.
do $$
declare t text;
begin
  foreach t in array array['manga_series', 'manga_volumes', 'manga_arcs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select on table public.%I to anon, authenticated', t);
    execute format('grant insert, update, delete on table public.%I to authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_public_read', t);
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)',
                   t || '_public_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_admin())',
                   t || '_admin_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_admin()) with check (public.is_admin())',
                   t || '_admin_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.is_admin())',
                   t || '_admin_delete', t);
  end loop;
end
$$;

-- Chapters: the public sees only RELEASED chapters (published and publish_at
-- reached). Drafts, archived and not-yet-released chapters are admin-only.
alter table public.manga_chapters enable row level security;
revoke all on table public.manga_chapters from anon, authenticated;
grant select on table public.manga_chapters to anon, authenticated;
grant insert, update, delete on table public.manga_chapters to authenticated;
grant all on table public.manga_chapters to service_role;
drop policy if exists manga_chapters_read on public.manga_chapters;
create policy manga_chapters_read on public.manga_chapters
  for select to anon, authenticated
  using ((status = 'published' and publish_at <= now()) or public.is_admin());
drop policy if exists manga_chapters_admin_insert on public.manga_chapters;
create policy manga_chapters_admin_insert on public.manga_chapters
  for insert to authenticated with check (public.is_admin());
drop policy if exists manga_chapters_admin_update on public.manga_chapters;
create policy manga_chapters_admin_update on public.manga_chapters
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
-- Only drafts can be deleted; published work is archived instead.
drop policy if exists manga_chapters_admin_delete on public.manga_chapters;
create policy manga_chapters_admin_delete on public.manga_chapters
  for delete to authenticated using (public.is_admin() and status = 'draft');

-- Page rows are admin-only. Readers get pages from the Worker manifest.
alter table public.manga_chapter_pages enable row level security;
revoke all on table public.manga_chapter_pages from anon, authenticated;
grant select, insert, update, delete on table public.manga_chapter_pages to authenticated;
grant all on table public.manga_chapter_pages to service_role;
drop policy if exists manga_chapter_pages_admin_all on public.manga_chapter_pages;
create policy manga_chapter_pages_admin_all on public.manga_chapter_pages
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Default series row (idempotent).
insert into public.manga_series (slug, title)
values ('euphoria', 'EUPHORIA')
on conflict (slug) do nothing;

-- Admin page operations (security INVOKER: RLS + an explicit is_admin guard).
create or replace function public.manga_append_pages(
  p_chapter_id uuid, p_asset_ids uuid[], p_spreads boolean[] default null)
returns setof public.manga_chapter_pages
language plpgsql
set search_path = ''
as $$
declare
  start_pos integer;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_asset_ids is null or array_length(p_asset_ids, 1) is null then
    return;
  end if;
  -- Serialise concurrent appends to the same chapter.
  perform 1 from public.manga_chapters where id = p_chapter_id for update;
  if not found then
    raise exception 'chapter not found' using errcode = 'P0002';
  end if;
  select coalesce(max(position), 0) into start_pos
    from public.manga_chapter_pages where chapter_id = p_chapter_id;
  return query
    insert into public.manga_chapter_pages (chapter_id, position, asset_id, is_spread)
    select p_chapter_id, start_pos + a.ord::integer, a.asset_id,
           coalesce(p_spreads[a.ord::integer], false)
      from unnest(p_asset_ids) with ordinality as a(asset_id, ord)
    returning *;
end;
$$;
revoke all on function public.manga_append_pages(uuid, uuid[], boolean[]) from public, anon, authenticated;
grant execute on function public.manga_append_pages(uuid, uuid[], boolean[]) to authenticated, service_role;

create or replace function public.manga_reorder_pages(p_chapter_id uuid, p_page_ids uuid[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  n_existing integer;
  n_given integer;
  n_distinct integer;
  n_matching integer;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select count(*) into n_existing from public.manga_chapter_pages where chapter_id = p_chapter_id;
  n_given := coalesce(array_length(p_page_ids, 1), 0);
  select count(distinct x) into n_distinct from unnest(p_page_ids) as x;
  select count(*) into n_matching
    from public.manga_chapter_pages
   where chapter_id = p_chapter_id and id = any (p_page_ids);
  if n_given <> n_existing or n_distinct <> n_given or n_matching <> n_given then
    raise exception 'page list must contain every page of the chapter exactly once'
      using errcode = '22023';
  end if;
  set constraints public.manga_chapter_pages_position_unique deferred;
  update public.manga_chapter_pages p
     set position = o.ord::integer
    from unnest(p_page_ids) with ordinality as o(id, ord)
   where p.id = o.id and p.chapter_id = p_chapter_id;
  set constraints public.manga_chapter_pages_position_unique immediate;
end;
$$;
revoke all on function public.manga_reorder_pages(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.manga_reorder_pages(uuid, uuid[]) to authenticated, service_role;

create or replace function public.manga_delete_page(p_page_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_chapter uuid;
  v_pos integer;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  delete from public.manga_chapter_pages where id = p_page_id
  returning chapter_id, position into v_chapter, v_pos;
  if v_chapter is null then
    return;
  end if;
  set constraints public.manga_chapter_pages_position_unique deferred;
  update public.manga_chapter_pages
     set position = position - 1
   where chapter_id = v_chapter and position > v_pos;
  set constraints public.manga_chapter_pages_position_unique immediate;
end;
$$;
revoke all on function public.manga_delete_page(uuid) from public, anon, authenticated;
grant execute on function public.manga_delete_page(uuid) to authenticated, service_role;

-- Teaser data for announced, not-yet-released chapters. Exposes only these
-- columns (never pages), so "upcoming" can be shown without leaking content.
create or replace function public.manga_upcoming_chapters()
returns table (
  id uuid, series_id uuid, volume_id uuid, arc_id uuid, number numeric,
  slug text, title text, summary text, cover_asset_id uuid,
  publish_at timestamptz, access_level text, mature boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.series_id, c.volume_id, c.arc_id, c.number, c.slug, c.title,
         c.summary, c.cover_asset_id, c.publish_at, c.access_level, c.mature
    from public.manga_chapters c
   where c.status = 'published' and c.publish_at > now() and c.announce
   order by c.publish_at asc
   limit 24;
$$;
revoke all on function public.manga_upcoming_chapters() from public, anon, authenticated;
grant execute on function public.manga_upcoming_chapters() to anon, authenticated, service_role;

-- Everything the Worker needs to build a reader manifest in one round trip.
-- service_role only; the Worker decides visibility and entitlement.
create or replace function public.manga_manifest_source(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with c as (
    select * from public.manga_chapters where slug = p_slug
  )
  select case when not exists (select 1 from c) then null else jsonb_build_object(
    'chapter', (select to_jsonb(c.*) from c),
    'series', (select jsonb_build_object(
                 'slug', s.slug, 'title', s.title,
                 'default_reading_direction', s.default_reading_direction,
                 'default_view_mode', s.default_view_mode)
               from public.manga_series s join c on s.id = c.series_id),
    'pages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'position', p.position, 'is_spread', p.is_spread,
               'alt_text', p.alt_text, 'asset_id', a.id, 'r2_key', a.r2_key,
               'content_type', a.content_type, 'width', a.width, 'height', a.height)
             order by p.position)
        from public.manga_chapter_pages p
        join public.media_assets a on a.id = p.asset_id
        join c on c.id = p.chapter_id), '[]'::jsonb),
    'prev', (select jsonb_build_object('slug', x.slug, 'title', x.title, 'number', x.number)
               from public.manga_chapters x join c on x.series_id = c.series_id
              where x.status = 'published' and x.publish_at <= now() and x.number < c.number
              order by x.number desc limit 1),
    'next', (select jsonb_build_object('slug', x.slug, 'title', x.title, 'number', x.number)
               from public.manga_chapters x join c on x.series_id = c.series_id
              where x.status = 'published' and x.publish_at <= now() and x.number > c.number
              order by x.number asc limit 1)
  ) end;
$$;
revoke all on function public.manga_manifest_source(text) from public, anon, authenticated;
grant execute on function public.manga_manifest_source(text) to service_role;

-- ============================================================================
-- F. Reader activity: progress + bookmarks (own rows only)
-- ============================================================================
create table if not exists public.manga_reading_progress (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chapter_id uuid not null references public.manga_chapters (id) on delete cascade,
  last_page integer not null default 1 check (last_page between 1 and 1000),
  max_page integer not null default 1 check (max_page between 1 and 1000),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, chapter_id)
);
create index if not exists manga_reading_progress_recent_idx
  on public.manga_reading_progress (user_id, updated_at desc);

create table if not exists public.manga_bookmarks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chapter_id uuid not null references public.manga_chapters (id) on delete cascade,
  page integer not null check (page between 1 and 1000),
  note text check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (user_id, chapter_id, page)
);

do $$
declare t text;
begin
  foreach t in array array['manga_reading_progress', 'manga_bookmarks']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format('create policy %I on public.%I for all to authenticated
                    using (user_id = (select auth.uid()))
                    with check (user_id = (select auth.uid()))', t || '_own', t);
  end loop;
end
$$;

-- ============================================================================
-- G. Site settings (configurable messaging / switches) + production roadmap
-- ============================================================================
create table if not exists public.site_settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,63}$'),
  value jsonb not null,
  is_public boolean not null default true,
  description text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null
);
drop trigger if exists site_settings_touch on public.site_settings;
create trigger site_settings_touch before update on public.site_settings
  for each row execute function public.manga_touch_updated_at();
alter table public.site_settings enable row level security;
revoke all on table public.site_settings from anon, authenticated;
grant select on table public.site_settings to anon, authenticated;
grant insert, update, delete on table public.site_settings to authenticated;
grant all on table public.site_settings to service_role;
drop policy if exists site_settings_read on public.site_settings;
create policy site_settings_read on public.site_settings
  for select to anon, authenticated using (is_public or public.is_admin());
drop policy if exists site_settings_admin_insert on public.site_settings;
create policy site_settings_admin_insert on public.site_settings
  for insert to authenticated with check (public.is_admin());
drop policy if exists site_settings_admin_update on public.site_settings;
create policy site_settings_admin_update on public.site_settings
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists site_settings_admin_delete on public.site_settings;
create policy site_settings_admin_delete on public.site_settings
  for delete to authenticated using (public.is_admin());

-- Defaults (never overwrite an administrator's edits on re-run).
insert into public.site_settings (key, value, is_public, description) values
  ('premium_enabled', 'false', true,
   'Master switch for subscription checkout. Enforced by the Worker, not just hidden in the UI.'),
  ('mission_message',
   '"AI is helping us get EUPHORIA off the ground. Your support will help us build the team that takes it to the next level."',
   true, 'Artist-funding message shown across the manga and subscription experience.'),
  ('premium_name', '"EUPHORIA Premium"', true, 'Display name of the subscription.'),
  ('premium_price_label', '"$4.99 / month"', true,
   'Display-only price label. The charged price is the Stripe Price configured on the Worker.'),
  ('premium_price_label_yearly', '"$49.99 / year"', true,
   'Display-only yearly price label. The charged price is the Worker''s yearly Stripe Price; empty while yearly is not on sale.'),
  ('premium_countries', '{"mode": "stripe_tax"}', false,
   'Where Premium is sold (checked at checkout from the visitor''s country; free chapters are unaffected). {"mode":"stripe_tax"} = the countries where Managed Payments handles the tax (the Worker''s built-in list); {"mode":"list","countries":["US","CA"]} = exactly these; {"mode":"all"} = anywhere Stripe sells.'),
  ('premium_yearly_savings_label', '"About two months free"', true,
   'Display-only note beside the annual plan (12 months at the monthly price vs the annual price). Empty hides it.'),
  ('premium_benefits',
   '["Every subscriber-exclusive chapter, on any device", "New premium chapters as they release", "Exclusive artwork and lore drops", "Directly fund human artists joining the EUPHORIA team"]',
   true, 'Bullet list on the subscription landing page.'),
  ('kickstarter', '{"url": null, "status": "prelaunch"}', true,
   'Kickstarter CTA. status: prelaunch | live | ended. With no url the CTA points to the Founder List.'),
  ('amazon', '{"store_url": null}', true,
   'Default Amazon link (author/series page). Chapters and volumes can override it.'),
  ('support_email', 'null', true,
   'Public support / legal contact. Null falls back to the build-time VITE_SUPPORT_EMAIL.'),
  ('roadmap_enabled', 'false', true, 'Show the public production roadmap page.')
on conflict (key) do nothing;

create table if not exists public.roadmap_items (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in (
    'artist_hiring', 'funding_milestone', 'commissioned_art',
    'production_update', 'manga', 'rpg')),
  title text not null check (char_length(title) between 1 and 160),
  body text check (body is null or char_length(body) <= 8000),
  status text not null default 'planned' check (status in ('planned', 'in_progress', 'done')),
  -- Financial figures appear ONLY when an administrator enters them. Nothing in
  -- the platform computes or publishes revenue automatically.
  goal_amount_cents bigint check (goal_amount_cents is null or goal_amount_cents > 0),
  current_amount_cents bigint check (current_amount_cents is null or current_amount_cents >= 0),
  amount_note text check (amount_note is null or char_length(amount_note) <= 300),
  image_asset_id uuid references public.media_assets (id) on delete set null,
  sort integer not null default 0,
  published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists roadmap_items_touch on public.roadmap_items;
create trigger roadmap_items_touch before update on public.roadmap_items
  for each row execute function public.manga_touch_updated_at();
alter table public.roadmap_items enable row level security;
revoke all on table public.roadmap_items from anon, authenticated;
grant select on table public.roadmap_items to anon, authenticated;
grant insert, update, delete on table public.roadmap_items to authenticated;
grant all on table public.roadmap_items to service_role;
drop policy if exists roadmap_items_read on public.roadmap_items;
create policy roadmap_items_read on public.roadmap_items
  for select to anon, authenticated using (published or public.is_admin());
drop policy if exists roadmap_items_admin_insert on public.roadmap_items;
create policy roadmap_items_admin_insert on public.roadmap_items
  for insert to authenticated with check (public.is_admin());
drop policy if exists roadmap_items_admin_update on public.roadmap_items;
create policy roadmap_items_admin_update on public.roadmap_items
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists roadmap_items_admin_delete on public.roadmap_items;
create policy roadmap_items_admin_delete on public.roadmap_items
  for delete to authenticated using (public.is_admin());

-- Is this asset publicly displayable without a signature? True only for a
-- cover of a released or announced chapter, a volume cover, or the image of a
-- published roadmap item. service_role only (the Worker's /media/public route).
-- Defined after roadmap_items because SQL function bodies are validated at
-- creation time.
create or replace function public.media_public_asset(p_asset_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('r2_key', a.r2_key, 'content_type', a.content_type)
    from public.media_assets a
   where a.id = p_asset_id
     -- Page images are never public, even if one is (mistakenly) used as a cover:
     -- readers only ever reach them through the manifest's signed URLs.
     and a.kind <> 'page'
     and (
       exists (select 1 from public.manga_chapters c
                where c.cover_asset_id = a.id
                  and c.status = 'published'
                  and (c.publish_at <= now() or c.announce))
       or exists (select 1 from public.manga_volumes v where v.cover_asset_id = a.id)
       or exists (select 1 from public.roadmap_items r
                   where r.image_asset_id = a.id and r.published)
     );
$$;
revoke all on function public.media_public_asset(uuid) from public, anon, authenticated;
grant execute on function public.media_public_asset(uuid) to service_role;

-- ============================================================================
-- H. First-party analytics (written by the Worker; admin-readable)
-- ============================================================================
create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  event text not null check (event in (
    'chapter_open', 'chapter_complete', 'paywall_view', 'cta_click',
    'checkout_start', 'signup', 'subscribe_success')),
  chapter_id uuid references public.manga_chapters (id) on delete set null,
  page integer check (page is null or page between 1 and 1000),
  visitor_id uuid,
  user_id uuid references auth.users (id) on delete set null,
  is_subscriber boolean,
  cta text check (cta is null or cta in ('amazon', 'subscribe', 'kickstarter', 'founder_list', 'shop')),
  referrer_host text check (referrer_host is null or char_length(referrer_host) <= 200),
  utm_source text check (utm_source is null or char_length(utm_source) <= 100),
  utm_medium text check (utm_medium is null or char_length(utm_medium) <= 100),
  utm_campaign text check (utm_campaign is null or char_length(utm_campaign) <= 100),
  country text check (country is null or char_length(country) = 2)
);
create index if not exists analytics_events_time_idx on public.analytics_events (occurred_at);
create index if not exists analytics_events_chapter_idx
  on public.analytics_events (chapter_id, event, occurred_at);
alter table public.analytics_events enable row level security;
revoke all on table public.analytics_events from anon, authenticated;
grant select on table public.analytics_events to authenticated;
grant all on table public.analytics_events to service_role;
drop policy if exists analytics_events_admin_select on public.analytics_events;
create policy analytics_events_admin_select on public.analytics_events
  for select to authenticated using (public.is_admin());

-- ============================================================================
-- I. Admin reporting + subscriber search (security definer, admin-guarded)
-- ============================================================================
-- Analytics events in [p_from, p_to) with a reader identity and an acquisition
-- channel. Identity: the account when known, else the browser's visitor id,
-- folded into the account once that browser is seen signed in. Channel: the
-- identity's FIRST recorded source (UTM source, else referring site) up to
-- p_to, so a subscription started days after a Substack visit is credited to
-- Substack. Server-recorded events (checkout_start, subscribe_success) carry
-- no source of their own. Internal: only admin_metrics (security definer) calls it.
create or replace function public.manga_attributed_events(p_from timestamptz, p_to timestamptz)
returns table (event text, ident text, channel text)
language sql
stable
security definer
set search_path = ''
as $$
  with ev as (
    select e.* from public.analytics_events e where e.occurred_at < p_to
  ),
  links as (
    select distinct on (visitor_id) visitor_id, user_id
      from ev where visitor_id is not null and user_id is not null
     order by visitor_id, occurred_at
  ),
  idents as (
    select ev.event, ev.occurred_at,
           coalesce(coalesce(ev.user_id, l.user_id)::text, ev.visitor_id::text) as ident,
           lower(coalesce(ev.utm_source, ev.referrer_host)) as src
      from ev left join links l on l.visitor_id = ev.visitor_id
  ),
  first_touch as (
    select distinct on (ident) ident, src
      from idents where src is not null and ident is not null
     order by ident, occurred_at
  )
  select i.event, i.ident,
         case
           when f.src is null then 'Direct'
           when f.src like '%substack%' then 'Substack'
           when f.src like '%webtoon%' then 'WEBTOON'
           when f.src ~ '(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|naver|brave)\.' then 'Search'
           when f.src ~ '(^|\.)(t\.co|twitter\.com|x\.com|facebook\.com|instagram\.com|reddit\.com|tiktok\.com|youtube\.com|discord\.com|discord\.gg|bsky\.app|threads\.net|tumblr\.com|pinterest\.com)$'
             or f.src in ('twitter', 'x', 'facebook', 'instagram', 'reddit', 'tiktok', 'youtube', 'discord', 'bluesky', 'threads', 'tumblr')
             then 'Social'
           else 'Other'
         end as channel
    from idents i left join first_touch f on f.ident = i.ident
   where i.occurred_at >= p_from and i.ident is not null;
$$;
revoke all on function public.manga_attributed_events(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.manga_attributed_events(timestamptz, timestamptz) to service_role;

create or replace function public.admin_metrics(
  p_livemode boolean, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'livemode', p_livemode),
    'registered_users', (select count(*) from auth.users),
    'reader_accounts', (select count(*) from public.reader_accounts),
    'verified_readers', (select count(*) from public.reader_accounts where email_verified_at is not null),
    'active_subscribers', (select count(distinct s.user_id) from public.subscriptions s
                            where s.livemode = p_livemode and s.status in ('active', 'trialing', 'past_due')),
    'past_due_subscribers', (select count(distinct s.user_id) from public.subscriptions s
                              where s.livemode = p_livemode and s.status = 'past_due'),
    'pending_cancellations', (select count(*) from public.subscriptions s
                               where s.livemode = p_livemode and s.status in ('active', 'trialing')
                                 and s.cancel_at_period_end),
    'grants_waiting', (select count(*) from public.access_grants g
                        where g.user_id is null and g.revoked_at is null
                          and (g.ends_at is null or g.ends_at > now())),
    'complimentary_active', (select count(distinct g.user_id) from public.access_grants g
                              where g.revoked_at is null and g.starts_at <= now()
                                and (g.ends_at is null or g.ends_at > now())),
    'new_subscriptions', (select count(*) from public.subscriptions s
                           where s.livemode = p_livemode
                             and s.stripe_created_at >= p_from and s.stripe_created_at < p_to),
    'cancelled_subscriptions', (select count(*) from public.subscriptions s
                                 where s.livemode = p_livemode
                                   and s.canceled_at >= p_from and s.canceled_at < p_to),
    -- Monthly recurring revenue (minor units) from active subscriptions, by currency.
    'mrr', coalesce((select jsonb_object_agg(currency, amount) from (
              select s.currency, sum(
                case s.billing_interval
                  when 'month' then s.unit_amount::numeric / greatest(s.interval_count, 1)
                  when 'year'  then s.unit_amount::numeric / (12 * greatest(s.interval_count, 1))
                  when 'week'  then s.unit_amount::numeric * 52 / (12 * greatest(s.interval_count, 1))
                  when 'day'   then s.unit_amount::numeric * 365 / (12 * greatest(s.interval_count, 1))
                  else 0 end)::bigint as amount
              from public.subscriptions s
             where s.livemode = p_livemode and s.status in ('active', 'trialing', 'past_due')
               and s.unit_amount is not null and s.currency is not null
             group by s.currency) m), '{}'::jsonb),
    -- Actually collected (paid invoices minus refunds), by currency.
    'collected', coalesce((select jsonb_object_agg(currency, amount) from (
              select currency, sum(amount)::bigint as amount from (
                select i.currency, i.amount_paid as amount from public.billing_invoices i
                 where i.livemode = p_livemode and i.paid_at >= p_from and i.paid_at < p_to
                union all
                select r.currency, -r.amount from public.billing_refunds r
                 where r.livemode = p_livemode and r.status = 'succeeded'
                   and r.stripe_created_at >= p_from and r.stripe_created_at < p_to
              ) x group by currency) m), '{}'::jsonb),
    'disputes', (select count(*) from public.billing_disputes d
                  where d.livemode = p_livemode and d.stripe_created_at >= p_from and d.stripe_created_at < p_to),
    -- Churn inputs: subscriptions live at the start of the range, and those that ended inside it.
    'active_at_start', (select count(*) from public.subscriptions s
                         where s.livemode = p_livemode and s.stripe_created_at < p_from
                           and s.status not in ('incomplete', 'incomplete_expired')
                           and (s.ended_at is null or s.ended_at >= p_from)),
    'ended_subscriptions', (select count(*) from public.subscriptions s
                             where s.livemode = p_livemode and s.ended_at >= p_from and s.ended_at < p_to),
    -- Active subscriptions and MRR (minor units) split by billing interval: {"month": {...}, "year": {...}}.
    'active_by_interval', coalesce((select jsonb_object_agg(billing_interval, n) from (
              select coalesce(s.billing_interval, 'unknown') as billing_interval, count(*) as n
                from public.subscriptions s
               where s.livemode = p_livemode and s.status in ('active', 'trialing', 'past_due')
               group by 1) x), '{}'::jsonb),
    'mrr_by_interval', coalesce((select jsonb_object_agg(billing_interval, amounts) from (
              select billing_interval, jsonb_object_agg(currency, amount) as amounts from (
                select coalesce(s.billing_interval, 'unknown') as billing_interval, s.currency, sum(
                  case s.billing_interval
                    when 'month' then s.unit_amount::numeric / greatest(s.interval_count, 1)
                    when 'year'  then s.unit_amount::numeric / (12 * greatest(s.interval_count, 1))
                    else 0 end)::bigint as amount
                  from public.subscriptions s
                 where s.livemode = p_livemode and s.status in ('active', 'trialing', 'past_due')
                   and s.unit_amount is not null and s.currency is not null
                 group by 1, 2) y group by billing_interval) x), '{}'::jsonb),
    -- Failed renewal or first payments in range (Stripe invoice.payment_failed deliveries).
    'failed_payments', (select count(*) from public.stripe_events ev
                         where ev.livemode = p_livemode and ev.type = 'invoice.payment_failed'
                           and ev.stripe_created_at >= p_from and ev.stripe_created_at < p_to),
    -- Money in range by currency: gross paid, tax within it, refunds. Stripe's fees are not here:
    -- the Worker's key deliberately can't read the balance (see Stripe -> Reports).
    'revenue', jsonb_build_object(
      'gross', coalesce((select jsonb_object_agg(currency, amount) from (
                 select i.currency, sum(i.amount_paid)::bigint as amount from public.billing_invoices i
                  where i.livemode = p_livemode and i.paid_at >= p_from and i.paid_at < p_to
                  group by i.currency) m), '{}'::jsonb),
      'tax', coalesce((select jsonb_object_agg(currency, amount) from (
                 select i.currency, sum(coalesce(i.tax, 0))::bigint as amount from public.billing_invoices i
                  where i.livemode = p_livemode and i.paid_at >= p_from and i.paid_at < p_to
                  group by i.currency) m), '{}'::jsonb),
      'refunds', coalesce((select jsonb_object_agg(currency, amount) from (
                 select r.currency, sum(r.amount)::bigint as amount from public.billing_refunds r
                  where r.livemode = p_livemode and r.status = 'succeeded'
                    and r.stripe_created_at >= p_from and r.stripe_created_at < p_to
                  group by r.currency) m), '{}'::jsonb)),
    -- Where paying readers are (billing address on paid invoices in range).
    'billing_countries', coalesce((select jsonb_agg(row_to_json(b)) from (
              select coalesce(i.billing_country, '??') as country,
                     count(distinct i.stripe_customer_id) as payers, count(*) as invoices
                from public.billing_invoices i
               where i.livemode = p_livemode and i.paid_at >= p_from and i.paid_at < p_to and i.amount_paid > 0
               group by 1 order by 2 desc limit 50) b), '[]'::jsonb),
    'invoices_to_review', coalesce((select jsonb_agg(row_to_json(r)) from (
              select i.stripe_invoice_id, i.user_id, i.billing_country, i.review_reason,
                     i.amount_paid, i.currency, i.paid_at
                from public.billing_invoices i
               where i.livemode = p_livemode and i.review_reason is not null
                 and i.paid_at >= p_from and i.paid_at < p_to
               order by i.paid_at desc limit 50) r), '[]'::jsonb),
    'events', coalesce((select jsonb_object_agg(event, n) from (
              select e.event, count(*) as n from public.analytics_events e
               where e.occurred_at >= p_from and e.occurred_at < p_to group by e.event) ev), '{}'::jsonb),
    'unique_readers', (select count(distinct coalesce(e.user_id, e.visitor_id))
                         from public.analytics_events e
                        where e.event = 'chapter_open' and e.occurred_at >= p_from and e.occurred_at < p_to),
    'cta_clicks', coalesce((select jsonb_object_agg(cta, n) from (
              select e.cta, count(*) as n from public.analytics_events e
               where e.event = 'cta_click' and e.cta is not null
                 and e.occurred_at >= p_from and e.occurred_at < p_to group by e.cta) c), '{}'::jsonb),
    'acquisition', coalesce((select jsonb_agg(row_to_json(a)) from (
              select coalesce(e.utm_source, e.referrer_host, 'direct') as source,
                     count(*) filter (where e.event = 'chapter_open') as chapter_opens,
                     count(*) filter (where e.event = 'checkout_start') as checkouts
                from public.analytics_events e
               where e.occurred_at >= p_from and e.occurred_at < p_to
               group by 1 order by 2 desc limit 25) a), '[]'::jsonb),
    'funnel', (select jsonb_build_object(
                 'readers', count(distinct ident) filter (where event = 'chapter_open'),
                 'paywall_viewers', count(distinct ident) filter (where event = 'paywall_view'),
                 'signups', count(distinct ident) filter (where event = 'signup'),
                 'checkout_starters', count(distinct ident) filter (where event = 'checkout_start'),
                 'new_subscribers', count(distinct ident) filter (where event = 'subscribe_success'))
                 from public.manga_attributed_events(p_from, p_to)),
    'channels', coalesce((select jsonb_agg(row_to_json(c) order by c.readers desc, c.channel) from (
              select channel,
                     count(distinct ident) filter (where event = 'chapter_open') as readers,
                     count(distinct ident) filter (where event = 'signup') as signups,
                     count(distinct ident) filter (where event = 'checkout_start') as checkout_starters,
                     count(distinct ident) filter (where event = 'subscribe_success') as new_subscribers
                from public.manga_attributed_events(p_from, p_to)
               group by channel) c), '[]'::jsonb),
    'reader_countries', coalesce((select jsonb_agg(row_to_json(rc)) from (
              select coalesce(e.country, '??') as country,
                     count(distinct coalesce(e.user_id, e.visitor_id)) filter (where e.event = 'chapter_open') as readers,
                     count(*) filter (where e.event = 'checkout_start') as checkout_starts
                from public.analytics_events e
               where e.occurred_at >= p_from and e.occurred_at < p_to
               group by 1 order by 2 desc limit 50) rc), '[]'::jsonb),
    'chapters', coalesce((select jsonb_agg(row_to_json(ch)) from (
              select c.id, c.slug, c.number, c.title,
                     count(*) filter (where e.event = 'chapter_open') as opens,
                     count(distinct coalesce(e.user_id, e.visitor_id)) filter (where e.event = 'chapter_open') as unique_readers,
                     count(*) filter (where e.event = 'chapter_complete') as completions,
                     count(distinct coalesce(e.user_id, e.visitor_id)) filter (where e.event = 'chapter_complete') as unique_completions,
                     count(*) filter (where e.event = 'paywall_view') as paywall_views
                from public.manga_chapters c
                left join public.analytics_events e
                  on e.chapter_id = c.id and e.occurred_at >= p_from and e.occurred_at < p_to
               where c.status <> 'draft'
               group by c.id order by c.number desc limit 100) ch), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;
revoke all on function public.admin_metrics(boolean, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_metrics(boolean, timestamptz, timestamptz) to authenticated, service_role;

create or replace function public.admin_find_users(p_query text, p_livemode boolean)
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
