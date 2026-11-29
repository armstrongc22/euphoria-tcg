-- ════════════════════════════════════════════════════════════════════════════
-- STAGING ONLY: the hand-made TCG and site tables, for an EMPTY staging project.
-- GENERATED from production's schema capture of 2026-11-29 (Postgres 17.11).
-- Do not edit by hand. Regenerate with:
--   node scripts/staging/capture.mjs baseline <capture.csv> --preflight <preflight.csv>
--
-- NOT a migration, and it must never become one. Production already has these
-- tables (made by hand in the dashboard before migrations existed). It refuses
-- any project that already has TCG tables or accounts, so it can't touch
-- production.
--
-- Staging setup order (docs/staging.md):
--   1. this file;
--   2. every file in supabase/migrations/, in filename order (PvP, feedback,
--      PvP grants, then the manga platform);
--   3. synthetic data: node scripts/staging/seed-synthetic.mjs.
--
-- Proof: packages/core/test/production-structure.test.ts builds 1 and 2 on
-- Postgres and runs schema_capture.sql on it. The output must equal
-- production's for all nine TCG and site tables and their functions (columns,
-- constraints, indexes, RLS, policies, triggers, grants, Realtime). The read-only
-- preflight's fingerprints must equal production's too.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if to_regclass('public.profiles') is not null
     or to_regclass('public.match_history') is not null
     or to_regclass('public.owned_cards') is not null
     or to_regclass('public.reward_events') is not null
     or to_regclass('public.active_decks') is not null
     or to_regclass('public.interest_signups') is not null then
    raise exception 'Refusing: TCG tables already exist here. This file is for an EMPTY staging project, never production.';
  end if;
  if exists (select 1 from auth.users) then
    raise exception 'Refusing: this project already has accounts. Use a new, empty staging project.';
  end if;
end
$$;

-- profiles ------------------------------------------------------------------
create table public.profiles (
  id uuid not null,
  email text,
  selected_faction text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now(),
  constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint profiles_pkey PRIMARY KEY (id),
  constraint profiles_selected_faction_check CHECK ((selected_faction = ANY (ARRAY['Dwarf'::text, 'Monk'::text, 'Sonic'::text, 'Surfer'::text])))
);
alter table public.profiles enable row level security;
create policy "Users can insert their own profile" on public.profiles
  as permissive for insert to public with check ((auth.uid() = id));
create policy "Users can update their own profile" on public.profiles
  as permissive for update to public using ((auth.uid() = id)) with check ((auth.uid() = id));
create policy "Users can view their own profile" on public.profiles
  as permissive for select to public using ((auth.uid() = id));
revoke all on table public.profiles from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.profiles to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.profiles to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.profiles to service_role;

-- match_history -------------------------------------------------------------
create table public.match_history (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  player_faction text not null,
  opponent_faction text not null,
  winner text not null,
  result text not null,
  turns integer not null,
  lives_left_player integer not null,
  lives_left_opponent integer not null,
  warriors_summoned_player integer not null,
  warriors_summoned_opponent integer not null,
  direct_attacks_player integer not null,
  direct_attacks_opponent integer not null,
  created_at timestamp with time zone not null default now(),
  constraint match_history_pkey PRIMARY KEY (id),
  constraint match_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX match_history_user_created_at_idx ON public.match_history USING btree (user_id, created_at DESC);
alter table public.match_history enable row level security;
create policy "Users can insert their own match history" on public.match_history
  as permissive for insert to public with check ((auth.uid() = user_id));
create policy "Users can view their own match history" on public.match_history
  as permissive for select to public using ((auth.uid() = user_id));
create policy match_history_delete_own on public.match_history
  as permissive for delete to public using ((auth.uid() = user_id));
create policy match_history_insert_own on public.match_history
  as permissive for insert to public with check ((auth.uid() = user_id));
create policy match_history_select_own on public.match_history
  as permissive for select to public using ((auth.uid() = user_id));
revoke all on table public.match_history from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.match_history to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.match_history to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.match_history to service_role;

-- owned_cards ---------------------------------------------------------------
create table public.owned_cards (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  card_slug text not null,
  source text not null default 'reward'::text,
  created_at timestamp with time zone not null default now(),
  card_name text,
  card_type text,
  faction text,
  constraint owned_cards_pkey PRIMARY KEY (id),
  constraint owned_cards_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX owned_cards_user_created_idx ON public.owned_cards USING btree (user_id, created_at DESC);
alter table public.owned_cards enable row level security;
create policy owned_cards_delete_own on public.owned_cards
  as permissive for delete to public using ((auth.uid() = user_id));
create policy owned_cards_insert_own on public.owned_cards
  as permissive for insert to public with check ((auth.uid() = user_id));
create policy owned_cards_select_own on public.owned_cards
  as permissive for select to public using ((auth.uid() = user_id));
revoke all on table public.owned_cards from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.owned_cards to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.owned_cards to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.owned_cards to service_role;

-- reward_events -------------------------------------------------------------
create table public.reward_events (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  player_faction text not null,
  chosen_slug text not null,
  option_slugs text[] not null,
  created_at timestamp with time zone not null default now(),
  milestone integer,
  tier text,
  constraint reward_events_pkey PRIMARY KEY (id),
  constraint reward_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX reward_events_user_created_idx ON public.reward_events USING btree (user_id, created_at DESC);
CREATE UNIQUE INDEX reward_events_user_milestone_unique_idx ON public.reward_events USING btree (user_id, milestone) WHERE (milestone IS NOT NULL);
alter table public.reward_events enable row level security;
create policy reward_events_delete_own on public.reward_events
  as permissive for delete to public using ((auth.uid() = user_id));
create policy reward_events_insert_own on public.reward_events
  as permissive for insert to public with check ((auth.uid() = user_id));
create policy reward_events_select_own on public.reward_events
  as permissive for select to public using ((auth.uid() = user_id));
revoke all on table public.reward_events from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.reward_events to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.reward_events to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.reward_events to service_role;

-- active_decks --------------------------------------------------------------
create table public.active_decks (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null,
  faction text not null,
  cards jsonb not null,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint active_decks_faction_check CHECK ((faction = ANY (ARRAY['Dwarf'::text, 'Monk'::text, 'Sonic'::text, 'Surfer'::text]))),
  constraint active_decks_pkey PRIMARY KEY (id),
  constraint active_decks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX active_decks_user_faction_uniq ON public.active_decks USING btree (user_id, faction);
CREATE INDEX active_decks_user_updated_idx ON public.active_decks USING btree (user_id, updated_at DESC);
alter table public.active_decks enable row level security;
create policy active_decks_delete_own on public.active_decks
  as permissive for delete to public using ((auth.uid() = user_id));
create policy active_decks_insert_own on public.active_decks
  as permissive for insert to public with check ((auth.uid() = user_id));
create policy active_decks_select_own on public.active_decks
  as permissive for select to public using ((auth.uid() = user_id));
create policy active_decks_update_own on public.active_decks
  as permissive for update to public using ((auth.uid() = user_id)) with check ((auth.uid() = user_id));
revoke all on table public.active_decks from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.active_decks to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.active_decks to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.active_decks to service_role;

-- interest_signups ----------------------------------------------------------
create table public.interest_signups (
  id uuid not null default gen_random_uuid(),
  email text not null,
  source text not null default 'manga'::text,
  interests text[] not null default ARRAY[]::text[],
  consent boolean not null default false,
  referrer text,
  user_agent text,
  created_at timestamp with time zone not null default now(),
  constraint interest_signups_email_format CHECK (((email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text) AND (char_length(email) <= 200))),
  constraint interest_signups_pkey PRIMARY KEY (id),
  constraint interest_signups_source_allowed CHECK ((source = ANY (ARRAY['manga'::text, 'shop'::text, 'blog'::text, 'kickstarter'::text, 'home'::text])))
);
CREATE UNIQUE INDEX interest_signups_email_unique ON public.interest_signups USING btree (lower(email));
alter table public.interest_signups enable row level security;
create policy interest_signups_insert_anon on public.interest_signups
  as permissive for insert to anon, authenticated with check (((consent = true) AND (char_length(email) <= 200) AND (source = ANY (ARRAY['manga'::text, 'shop'::text, 'blog'::text, 'kickstarter'::text, 'home'::text]))));
revoke all on table public.interest_signups from anon, authenticated, service_role;
grant delete, insert, references, select, trigger, truncate, update on table public.interest_signups to anon;
grant delete, insert, references, select, trigger, truncate, update on table public.interest_signups to authenticated;
grant delete, insert, references, select, trigger, truncate, update on table public.interest_signups to service_role;

commit;
