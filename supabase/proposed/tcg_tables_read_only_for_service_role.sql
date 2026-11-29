-- ════════════════════════════════════════════════════════════════════════════
-- PROPOSED FOR PRODUCTION, NOT APPLIED. APPROVED FOR STAGING ONLY (owner,
-- 2026-11-29). Not a migration: `supabase db push` and CI never read this folder.
-- It refuses to run on any project with a real account (see the second guard),
-- so as written it runs on staging and nowhere else. Production needs the
-- owner's separate approval after the staging run (docs/security-roadmap.md,
-- SR-2). The guard is then removed and the file moves into supabase/migrations/
-- with a new timestamp.
--
-- What it does: the TCG and site tables become READ-ONLY for service_role. Every
-- server-side Supabase key resolves to that role: the legacy service_role key
-- and every new sb_secret_ key. So no server key (the manga Worker's, a leaked
-- one, a future script's) can insert, change or delete player data. RLS can't
-- do this: service_role bypasses RLS, but not table privileges.
--
-- What it leaves alone:
--   * players: anon and authenticated keep their grants; RLS still scopes each
--     player to their own rows (sign-up, rewards, decks, matches, PvP, reset);
--   * account deletion: foreign-key cascades run as the table owner, so deleting
--     an auth user still removes their TCG rows;
--   * SECURITY DEFINER functions (join_pvp_room) run as their owner;
--   * the SQL editor and Table Editor (postgres role);
--   * SELECT, so a server key can still read (for future support tooling).
-- Proved on PGlite in packages/core/test/unified-account.test.ts.
--
-- Undo (same transaction shape):
--   grant insert, update, delete, truncate, references, trigger on <the tables> to service_role;
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
declare
  missing text;
begin
  select string_agg(t, ', ') into missing
    from unnest(array['profiles', 'match_history', 'owned_cards', 'reward_events', 'active_decks',
                      'feedback_reports', 'pvp_rooms', 'pvp_matches', 'interest_signups']) as t
   where to_regclass('public.' || t) is null;
  if missing is not null then
    raise exception 'Refusing: these tables are missing, so this is not the expected project: %', missing;
  end if;
  -- Staging only: every account must use a reserved test domain. Production has real accounts.
  if exists (select 1 from auth.users
              where email is null or email !~* '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$') then
    raise exception 'Refusing: this project has accounts outside reserved test domains, so it is not staging. Approved for staging only.';
  end if;
end
$$;

revoke insert, update, delete, truncate, references, trigger
  on table public.profiles, public.match_history, public.owned_cards, public.reward_events,
           public.active_decks, public.feedback_reports, public.pvp_rooms, public.pvp_matches,
           public.interest_signups
  from service_role;

commit;
