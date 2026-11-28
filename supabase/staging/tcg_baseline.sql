-- ════════════════════════════════════════════════════════════════════════════
-- STAGING ONLY: the hand-made TCG and site tables, for an EMPTY staging project.
--
-- NOT a migration, and it must never become one: production already has these
-- tables (made by hand in the SQL editor before migrations existed), and
-- `supabase db push` would fail on the existing policies. It refuses to run on
-- any project that already has TCG tables or accounts, so it can't touch
-- production.
--
-- Staging setup order (docs/staging.md):
--   1. this file;
--   2. every file in supabase/migrations/, in filename order (PvP, feedback,
--      PvP grants, then the manga platform);
--   3. synthetic data: node scripts/staging/seed-synthetic.mjs.
--
-- Source: apps/web/README.md (its SQL blocks, verbatim) and apps/site/README.md
-- (interest_signups); profiles from the README's column table. A test keeps this
-- file equal to the READMEs (packages/core/test/unified-account.test.ts).
--
-- KNOWN GAP (2026-11-29): production differs from that documentation in four
-- tables. The read-only preflight fingerprints show:
--   profiles       policies and columns differ;
--   match_history  5 policies, not 3;
--   owned_cards    columns differ;
--   reward_events  columns differ.
-- Run supabase/verify/schema_capture.sql in production and update this file
-- from its output before relying on staging for TCG behaviour
-- (docs/production-schema.md).
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if to_regclass('public.profiles') is not null or to_regclass('public.owned_cards') is not null
     or to_regclass('public.match_history') is not null then
    raise exception 'Refusing: TCG tables already exist here. This file is for an EMPTY staging project, never production.';
  end if;
  if exists (select 1 from auth.users) then
    raise exception 'Refusing: this project already has accounts. Use a new, empty staging project.';
  end if;
end
$$;

-- profiles (apps/web/README.md column table) ---------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  selected_faction text,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);
alter table public.profiles enable row level security;
create policy "profiles_select_own" on public.profiles for select using (auth.uid() = id);
create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

-- match_history (apps/web/README.md) ----------------------------------------
create table if not exists public.match_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  player_faction text not null,
  opponent_faction text not null,
  winner text not null,
  result text not null check (result in ('win', 'loss', 'draw')),
  turns integer not null,
  lives_left_player integer not null,
  lives_left_opponent integer not null,
  warriors_summoned_player integer not null,
  warriors_summoned_opponent integer not null,
  direct_attacks_player integer not null,
  direct_attacks_opponent integer not null,
  created_at timestamptz not null default now()
);

alter table public.match_history enable row level security;

create policy "match_history_select_own"
  on public.match_history for select
  using (auth.uid() = user_id);

create policy "match_history_insert_own"
  on public.match_history for insert
  with check (auth.uid() = user_id);

create index if not exists match_history_user_created_idx
  on public.match_history (user_id, created_at desc);

-- owned_cards and reward_events (apps/web/README.md) -------------------------
-- owned_cards: reward cards a player has earned -------------------------
create table if not exists public.owned_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  card_slug text not null,
  card_name text not null,
  faction text not null,
  card_type text not null check (card_type in ('Warrior', 'Attack', 'Item', 'Weapon')),
  source text not null default 'reward',
  created_at timestamptz not null default now()
);

alter table public.owned_cards enable row level security;

create policy "owned_cards_select_own"
  on public.owned_cards for select
  using (auth.uid() = user_id);

create policy "owned_cards_insert_own"
  on public.owned_cards for insert
  with check (auth.uid() = user_id);

create index if not exists owned_cards_user_created_idx
  on public.owned_cards (user_id, created_at desc);

-- Rewards "don't stick" troubleshooting. The reward claim does TWO writes:
-- an INSERT into owned_cards and an INSERT into reward_events, then reads the
-- owned row back. Both tables therefore need an INSERT policy AND owned_cards
-- needs a SELECT policy. A missing INSERT policy makes the claim fail with
-- "new row violates row-level security policy" (code 42501); a missing SELECT
-- policy lets the INSERT succeed but reads return zero rows. Re-apply all of
-- them idempotently (safe to run repeatedly — avoids "policy already exists"):
--   drop policy if exists "owned_cards_select_own" on public.owned_cards;
--   create policy "owned_cards_select_own"
--     on public.owned_cards for select using (auth.uid() = user_id);
--   drop policy if exists "owned_cards_insert_own" on public.owned_cards;
--   create policy "owned_cards_insert_own"
--     on public.owned_cards for insert with check (auth.uid() = user_id);
-- To SEE which policies exist:
--   select tablename, policyname, cmd from pg_policies
--   where schemaname='public' and tablename in
--     ('owned_cards','reward_events','match_history','active_decks');
-- The app read-back-verifies each reward save and queues a retryable "pending
-- sync" banner (with the real Postgres error) when a save fails, so this
-- misconfig is visible and recoverable instead of silently losing the reward.

-- reward_events: which options were offered and which was chosen --------
create table if not exists public.reward_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  player_faction text not null,
  chosen_slug text not null,
  option_slugs text[] not null,
  milestone integer,
  tier integer,
  created_at timestamptz not null default now()
);

-- If the table predates the milestone work, add the columns in place. Leaving
-- existing rows' milestone/tier null is fine: eligibility is derived from the
-- win count, not from these rows.
alter table public.reward_events add column if not exists milestone integer;
alter table public.reward_events add column if not exists tier integer;

alter table public.reward_events enable row level security;

create policy "reward_events_select_own"
  on public.reward_events for select
  using (auth.uid() = user_id);

create policy "reward_events_insert_own"
  on public.reward_events for insert
  with check (auth.uid() = user_id);

create index if not exists reward_events_user_created_idx
  on public.reward_events (user_id, created_at desc);

-- delete policies for the progression reset (apps/web/README.md) -------------
-- Allow each user to delete only their own progression rows (reset on switch).
create policy "owned_cards_delete_own"
  on public.owned_cards for delete
  using (auth.uid() = user_id);

create policy "reward_events_delete_own"
  on public.reward_events for delete
  using (auth.uid() = user_id);

create policy "match_history_delete_own"
  on public.match_history for delete
  using (auth.uid() = user_id);

-- active_decks (apps/web/README.md) -----------------------------------------
-- active_decks: a player's saved custom 30-card deck, one per faction -----
create table if not exists public.active_decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  faction text not null,
  cards jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One active saved deck per user per faction.
create unique index if not exists active_decks_user_faction_uniq
  on public.active_decks (user_id, faction);

alter table public.active_decks enable row level security;

create policy "active_decks_select_own"
  on public.active_decks for select
  using (auth.uid() = user_id);

create policy "active_decks_insert_own"
  on public.active_decks for insert
  with check (auth.uid() = user_id);

create policy "active_decks_update_own"
  on public.active_decks for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "active_decks_delete_own"
  on public.active_decks for delete
  using (auth.uid() = user_id);

-- interest_signups: the Founder List (apps/site/README.md) -------------------
create table if not exists public.interest_signups (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  source      text not null default 'manga',
  interests   text[] not null default '{}',
  consent     boolean not null default false,
  referrer    text,
  user_agent  text,
  created_at  timestamptz not null default now(),
  constraint interest_signups_email_format
    check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 200),
  constraint interest_signups_source_allowed
    check (source in ('manga','shop','blog','kickstarter','home'))
);

-- One row per email (case-insensitive); a re-signup raises 23505, which the
-- client treats as a friendly "already on the list".
create unique index if not exists interest_signups_email_unique
  on public.interest_signups (lower(email));

alter table public.interest_signups enable row level security;

-- Anyone (anon or signed-in) may INSERT a consented, well-formed row.
create policy "interest_signups_insert_anon"
  on public.interest_signups for insert
  to anon, authenticated
  with check (
    consent = true
    and char_length(email) <= 200
    and source in ('manga','shop','blog','kickstarter','home')
  );

-- No select/update/delete policies → write-only via the anon key.

commit;
