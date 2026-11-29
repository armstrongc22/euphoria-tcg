-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for the PvP integrity migration (supabase/proposed/production/
-- pvp_integrity.sql, once applied as supabase/migrations/<version>_pvp_integrity.sql).
--
-- NOT a migration. Run it by hand (SQL editor or psql) only if the fix breaks a
-- PvP flow in production. It puts back exactly what the PvP migrations created:
-- the original pvp_rooms_insert and pvp_matches_insert policies (from
-- 20260702120000_pvp_schema.sql), and no guard trigger. That reopens SR-8.
-- It deletes no data. A test proves the result equals the state before the
-- fix (packages/core/test/production-fixes.test.ts).
--
-- Safety: refuses unless you first run, in the same session:
--   set euphoria.confirm_pvp_integrity_rollback = 'yes';
-- Afterwards mark the migration reverted so it can be applied again later:
--   supabase migration repair --status reverted <version>
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_pvp_integrity_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back the PvP integrity fix: run  set euphoria.confirm_pvp_integrity_rollback = ''yes'';  first';
  end if;
end
$$;

drop trigger if exists pvp_rooms_guard on public.pvp_rooms;
drop trigger if exists pvp_matches_guard on public.pvp_matches;
drop function if exists public.pvp_guard_identity();

drop policy if exists pvp_rooms_insert on public.pvp_rooms;
create policy pvp_rooms_insert on public.pvp_rooms
  for insert to authenticated
  with check (auth.uid() = created_by and auth.uid() = player_one);

drop policy if exists pvp_matches_insert on public.pvp_matches;
create policy pvp_matches_insert on public.pvp_matches
  for insert to authenticated
  with check (
    auth.uid() = player_one
    and exists (
      select 1 from public.pvp_rooms r
      where r.id = room_id
        and r.created_by = auth.uid()
        and r.player_one = player_one
        and r.player_two = player_two
    )
  );

commit;
