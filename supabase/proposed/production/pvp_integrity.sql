-- ════════════════════════════════════════════════════════════════════════════
-- PRODUCTION MIGRATION, PREPARED, NOT APPLIED. Needs the owner's approval
-- (ENGINE_LOCK: it changes PvP behaviour). Procedure: docs/production-fixes.md.
-- On approval it is copied to supabase/migrations/<version>_pvp_integrity.sql;
-- the reviewed push to master then applies it (CI, `supabase db push`, which
-- runs each migration in a transaction). Rollback: pvp_integrity_down.sql.
--
-- The same change as the approved staging file supabase/proposed/pvp_integrity.sql
-- (applied on staging 2026-11-29; access matrix 0 FINDING), without its
-- staging-only guard. A test proves both leave the same policies, trigger,
-- function and grants (packages/core/test/production-fixes.test.ts).
--
-- Closes SR-8 (docs/security-roadmap.md): a player could seat another player in
-- their room or match without that player joining.
--   * New rooms start with no opponent; join_pvp_room still seats one.
--   * pvp_matches_insert compares the match with the room, as intended.
--   * A trigger stops direct client updates from changing who is in a room or
--     match (seats, creator, code, expiry, seed, decks). The seated opponent may
--     still leave.
-- Every flow in packages/core/src/pvp.ts keeps working (access-matrix.test.ts).
-- ════════════════════════════════════════════════════════════════════════════

do $$
begin
  if to_regclass('public.pvp_rooms') is null or to_regclass('public.pvp_matches') is null
     or to_regprocedure('public.join_pvp_room(text)') is null then
    raise exception 'Refusing: the PvP schema is missing, so this is not the expected project.';
  end if;
end
$$;

drop policy if exists pvp_rooms_insert on public.pvp_rooms;
create policy pvp_rooms_insert on public.pvp_rooms
  for insert to authenticated
  with check (auth.uid() = created_by and auth.uid() = player_one and player_two is null);

drop policy if exists pvp_matches_insert on public.pvp_matches;
create policy pvp_matches_insert on public.pvp_matches
  for insert to authenticated
  with check (
    auth.uid() = player_one
    and exists (
      select 1 from public.pvp_rooms r
       where r.id = pvp_matches.room_id
         and r.created_by = auth.uid()
         and r.player_one = pvp_matches.player_one
         and r.player_two = pvp_matches.player_two
    )
  );

-- Runs as the caller (not SECURITY DEFINER), so current_user tells a direct
-- client write (authenticated, anon) from join_pvp_room, which runs as its owner.
create or replace function public.pvp_guard_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_table_name = 'pvp_rooms' then
    if new.room_code is distinct from old.room_code or new.created_by is distinct from old.created_by
       or new.player_one is distinct from old.player_one or new.expires_at is distinct from old.expires_at
       or new.created_at is distinct from old.created_at then
      raise exception 'A room''s creator, code and expiry cannot change.' using errcode = '42501';
    end if;
    -- Only join_pvp_room seats an opponent. The seated opponent may leave.
    if new.player_two is distinct from old.player_two
       and not (new.player_two is null and old.player_two = auth.uid()) then
      raise exception 'Players join a room only through its code.' using errcode = '42501';
    end if;
  else
    if new.room_id is distinct from old.room_id or new.player_one is distinct from old.player_one
       or new.player_two is distinct from old.player_two or new.seed is distinct from old.seed
       or new.player_one_deck is distinct from old.player_one_deck
       or new.player_two_deck is distinct from old.player_two_deck
       or new.created_at is distinct from old.created_at then
      raise exception 'A match''s players, seed and decks cannot change.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.pvp_guard_identity() from public, anon, authenticated, service_role;

drop trigger if exists pvp_rooms_guard on public.pvp_rooms;
create trigger pvp_rooms_guard before update on public.pvp_rooms
  for each row execute function public.pvp_guard_identity();

drop trigger if exists pvp_matches_guard on public.pvp_matches;
create trigger pvp_matches_guard before update on public.pvp_matches
  for each row execute function public.pvp_guard_identity();
