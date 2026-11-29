-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for the service_role read-only migration (supabase/proposed/
-- production/tcg_tables_read_only_for_service_role.sql, once applied as
-- supabase/migrations/<version>_tcg_tables_read_only_for_service_role.sql).
--
-- NOT a migration. Run it by hand only if a server-side process that must write
-- these tables turns out to exist. It gives service_role back exactly the
-- privileges the migration took; SELECT was never taken. It deletes no data. A
-- test proves the result equals the state before the fix
-- (packages/core/test/production-fixes.test.ts).
--
-- Safety: refuses unless you first run, in the same session:
--   set euphoria.confirm_service_role_read_only_rollback = 'yes';
-- Afterwards mark the migration reverted so it can be applied again later:
--   supabase migration repair --status reverted <version>
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_service_role_read_only_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back the service_role read-only fix: run  set euphoria.confirm_service_role_read_only_rollback = ''yes'';  first';
  end if;
end
$$;

grant insert, update, delete, truncate, references, trigger
  on table public.profiles, public.match_history, public.owned_cards, public.reward_events,
           public.active_decks, public.feedback_reports, public.pvp_rooms, public.pvp_matches,
           public.interest_signups
  to service_role;

commit;
