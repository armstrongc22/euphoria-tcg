-- ════════════════════════════════════════════════════════════════════════════
-- PROPOSED FOR PRODUCTION, NOT APPLIED THERE. APPROVED BY THE OWNER AND APPLIED
-- ON STAGING (2026-11-29). Not a migration: `supabase db push` and CI never read
-- this folder. It changes PvP behaviour protected by ENGINE_LOCK. It refuses to
-- run on any project with a real account (the first block below), so as written
-- it runs on staging and nowhere else. Production needs the owner's go-ahead
-- after the staging run (docs/security-roadmap.md, SR-8). The guard then comes
-- out and the file moves into supabase/migrations/ with a new timestamp.
--
-- The gap (found 2026-11-29 in production's schema capture, and in the repo's
-- PvP migration). A player can put ANOTHER player into their room or match
-- without that player ever joining. Three paths, all through the public API:
--   1. pvp_rooms_insert doesn't stop a new room naming an opponent (player_two).
--   2. pvp_rooms_update lets any participant rewrite player_two (and created_by,
--      room_code, expires_at) directly, which bypasses join_pvp_room.
--   3. pvp_matches_insert means to check that the match's players are the
--      room's players, but its subquery compares the room with itself:
--      "r.player_one = player_one" binds both names to r, so Postgres stored it
--      as (r.player_one = r.player_one), which is always true. A room creator
--      can start a match against anyone.
-- The named player then sees the room or match, and either side can edit it.
-- Nothing is read across accounts; the harm is fabricated PvP history, and
-- any future reward that trusted PvP results (SR-1).
--
-- What it changes:
--   * New rooms start with no opponent. join_pvp_room (SECURITY DEFINER) still
--     seats one, as now.
--   * pvp_matches_insert compares the match with the room, as intended.
--   * A trigger stops direct client updates from changing who is in a room or
--     match (seats, creator, code, expiry, seed, decks).
-- What it keeps: every flow in packages/core/src/pvp.ts: create, join by code,
-- ready with a deck, start, moves (action_log, current_player, status, winner,
-- version), and the creator abandoning a room. Proved on Postgres in
-- packages/core/test/access-matrix.test.ts.
--
-- An existing bug it neither causes nor fixes: a seated opponent can't leave a
-- room (leaveRoom sets player_two to null). pvp_rooms_update's WITH CHECK needs
-- the caller still in the row afterwards, so Postgres refuses it, and leaveRoom
-- ignores the error. The trigger below already allows that leave, so a later
-- fix only needs the policy (or a leave_pvp_room function).
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if to_regclass('public.pvp_rooms') is null or to_regclass('public.pvp_matches') is null
     or to_regprocedure('public.join_pvp_room(text)') is null then
    raise exception 'Refusing: the PvP schema is missing, so this is not the expected project.';
  end if;
  -- Staging only: every account must use a reserved test domain. Production has real accounts.
  if exists (select 1 from auth.users
              where email is null or email !~* '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$') then
    raise exception 'Refusing: this project has accounts outside reserved test domains, so it is not staging. Approved for staging only.';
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

commit;
