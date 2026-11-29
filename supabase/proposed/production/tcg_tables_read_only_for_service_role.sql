-- ════════════════════════════════════════════════════════════════════════════
-- PRODUCTION MIGRATION, PREPARED, NOT APPLIED. Needs the owner's approval
-- (docs/security-roadmap.md, SR-2). Procedure: docs/production-fixes.md. On
-- approval it is copied to
-- supabase/migrations/<version>_tcg_tables_read_only_for_service_role.sql; the
-- reviewed push to master then applies it. Rollback:
-- tcg_tables_read_only_for_service_role_down.sql.
--
-- The same change as the approved staging file
-- supabase/proposed/tcg_tables_read_only_for_service_role.sql (applied on
-- staging 2026-11-29), without its staging-only guard. A test proves both leave
-- the same grants (packages/core/test/production-fixes.test.ts).
--
-- What it does: the TCG and site tables become READ-ONLY for service_role, the
-- role every server-side Supabase key resolves to (the legacy service_role key
-- and every sb_secret_ key). No server key (the manga Worker's, a leaked one, a
-- future script's) can then insert, change or delete player data. RLS can't do
-- this: service_role bypasses RLS, but not table privileges.
--
-- Checked before preparing it (2026-11-29): nothing in production writes these
-- tables with a server key. The site and the TCG write them as the signed-in
-- player (anon/authenticated, under RLS); the manga Worker writes only manga
-- tables (allow-listed in apps/edge). The only server-key writers in the repo are
-- the preview verification clean-up scripts (scripts/verify-*-preview), which
-- target preview projects, never production.
--
-- What it leaves alone: players' grants and RLS; account deletion (foreign-key
-- cascades run as the table owner); SECURITY DEFINER functions such as
-- join_pvp_room; the SQL editor and Table Editor (postgres role); SELECT for
-- service_role (future support tooling can still read).
-- ════════════════════════════════════════════════════════════════════════════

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
end
$$;

revoke insert, update, delete, truncate, references, trigger
  on table public.profiles, public.match_history, public.owned_cards, public.reward_events,
           public.active_decks, public.feedback_reports, public.pvp_rooms, public.pvp_matches,
           public.interest_signups
  from service_role;
