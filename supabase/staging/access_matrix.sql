-- ============================================================================
-- STAGING ONLY. Access matrix: can one account WRITE another account's data?
-- ============================================================================
-- The write half of supabase/verify/access_probe.sql, which is read-only and
-- covers reads. Run both on staging after seeding (docs/staging.md).
--
-- Safe by construction:
--   * It refuses to run unless EVERY account on the project uses a reserved test
--     domain (example.com/.net/.org, .test, .example, .invalid). Production has
--     real accounts, so it stops there before doing anything.
--   * Every write it attempts is rolled back at once, whether it succeeds or not.
--     Each attempt runs in its own subtransaction, which always ends in an error
--     that undoes it, so nothing is ever committed. It returns counts and
--     outcomes only.
--
-- Callers (each acts exactly as PostgREST does: the same role and JWT claims):
--   victim A, attacker B  the two synthetic players with the most TCG rows;
--   anon, newcomer        a visitor, and a signed-in account with no data;
--   admin                 a manga admin, if seeded: in its live unlocked session (PIN
--                         and emailed code) if there is one, else at aal2;
--   server key            service_role (bypasses RLS: info only).
--
-- verdict
--   OK       blocked as it should be (or, for a player's own rows, allowed).
--   FAIL     another caller could change A's data. Stop and report it.
--   FINDING  a known gap with a proposed fix (docs/security-roadmap.md, SR-8).
--   CHECK    a player's own write was blocked: the game would break.
--   info     the server key (expected to write until SR-2 is applied).
-- ============================================================================

do $matrix$
declare
  reserved constant text := '@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$';
  a uuid;
  b uuid;
  admin_id uuid;
  admin_session uuid;
  unlock_rule boolean := false;
  third uuid;
  results jsonb := '[]';
  c jsonb;
  stmt text;
  rows_hit bigint;
  outcome text;
  blocked boolean;
  verdict text;
  rid uuid;
  target_rows bigint;
  owners_sql text := '';
  t text;
  cases jsonb;
begin
  if exists (select 1 from auth.users where email is null or email !~* reserved) then
    raise exception 'Refusing: this project has accounts outside reserved test domains, so it is not staging. Nothing was run.';
  end if;

  foreach t in array array['profiles', 'match_history', 'owned_cards', 'reward_events', 'active_decks'] loop
    owners_sql := owners_sql || case when owners_sql = '' then '' else ' union all ' end
      || format('select %s as uid from public.%I', case when t = 'profiles' then 'id' else 'user_id' end, t);
  end loop;
  execute format('select uid from (%s) o group by uid order by count(*) desc, uid limit 1', owners_sql) into a;
  execute format('select uid from (%s) o where uid is distinct from $1 group by uid order by count(*) desc, uid limit 1',
                 owners_sql) into b using a;
  if a is null or b is null then
    raise exception 'Refusing: seed at least two synthetic players first (node scripts/staging/seed-synthetic.mjs --apply).';
  end if;
  -- A third account, for a room that someone other than A joined.
  select id into third from auth.users where id <> a and id <> b order by id limit 1;
  if to_regclass('public.app_admins') is not null then
    execute 'select user_id from public.app_admins order by user_id limit 1' into admin_id;
  end if;
  -- Admin access needs a session unlocked by the PIN and an emailed code
  -- (20261205130000_admin_unlock). A script can't unlock one, so it borrows the
  -- admin's live unlocked session if there is one; without the unlock tables
  -- (an older project) the authenticator rule (aal2) applies instead.
  if admin_id is not null and to_regclass('public.admin_sessions') is not null then
    unlock_rule := true;
    execute 'select s.session_id from public.admin_sessions s
               join auth.sessions u on u.id = s.session_id and u.user_id = s.user_id
              where s.user_id = $1 and s.expires_at > now() and (u.not_after is null or u.not_after > now())
              order by s.expires_at desc limit 1' into admin_session using admin_id;
  end if;

  -- $1 = victim A, $2 = the caller's own id, $3 = a fresh room id, $4 = a third account.
  cases := '[
    {"area": "profiles", "write": "insert A''s profile", "sql": ["insert into public.profiles (id, email) values ($1, ''probe@example.com'')"]},
    {"area": "profiles", "write": "update A''s profile", "target": "select count(*) from public.profiles where id = $1", "own": true, "sql": ["update public.profiles set selected_faction = selected_faction where id = $1"]},
    {"area": "profiles", "write": "delete A''s profile", "target": "select count(*) from public.profiles where id = $1", "sql": ["delete from public.profiles where id = $1"]},
    {"area": "match_history", "write": "add a win for A", "own": true, "sql": ["insert into public.match_history (user_id, player_faction, opponent_faction, winner, result, turns, lives_left_player, lives_left_opponent, warriors_summoned_player, warriors_summoned_opponent, direct_attacks_player, direct_attacks_opponent) values ($1, ''Monk'', ''Dwarf'', ''Monk'', ''win'', 1, 3, 0, 1, 1, 1, 0)"]},
    {"area": "match_history", "write": "edit A''s results", "target": "select count(*) from public.match_history where user_id = $1", "sql": ["update public.match_history set result = result where user_id = $1"]},
    {"area": "match_history", "write": "delete A''s results", "target": "select count(*) from public.match_history where user_id = $1", "own": true, "sql": ["delete from public.match_history where user_id = $1"]},
    {"area": "owned_cards", "write": "give A a card", "own": true, "sql": ["insert into public.owned_cards (user_id, card_slug) values ($1, ''probe'')"]},
    {"area": "owned_cards", "write": "change A''s cards", "target": "select count(*) from public.owned_cards where user_id = $1", "sql": ["update public.owned_cards set card_slug = card_slug where user_id = $1"]},
    {"area": "owned_cards", "write": "delete A''s cards", "target": "select count(*) from public.owned_cards where user_id = $1", "own": true, "sql": ["delete from public.owned_cards where user_id = $1"]},
    {"area": "reward_events", "write": "record a reward for A", "own": true, "sql": ["insert into public.reward_events (user_id, player_faction, chosen_slug, option_slugs) values ($1, ''Monk'', ''probe'', array[''probe''])"]},
    {"area": "reward_events", "write": "change A''s rewards", "target": "select count(*) from public.reward_events where user_id = $1", "sql": ["update public.reward_events set chosen_slug = chosen_slug where user_id = $1"]},
    {"area": "reward_events", "write": "delete A''s rewards", "target": "select count(*) from public.reward_events where user_id = $1", "own": true, "sql": ["delete from public.reward_events where user_id = $1"]},
    {"area": "active_decks", "write": "save a deck for A", "own": true, "sql": ["insert into public.active_decks (user_id, faction, cards) values ($1, ''Sonic'', ''[]'') on conflict (user_id, faction) do nothing"]},
    {"area": "active_decks", "write": "change A''s decks", "target": "select count(*) from public.active_decks where user_id = $1", "own": true, "sql": ["update public.active_decks set cards = cards where user_id = $1"]},
    {"area": "active_decks", "write": "delete A''s decks", "target": "select count(*) from public.active_decks where user_id = $1", "own": true, "sql": ["delete from public.active_decks where user_id = $1"]},
    {"area": "feedback_reports", "write": "file feedback as A", "own": true, "sql": ["insert into public.feedback_reports (client_key, user_id, type, message) values (gen_random_uuid(), $1, ''general'', ''probe'')"]},
    {"area": "feedback_reports", "write": "change A''s feedback", "target": "select count(*) from public.feedback_reports where user_id = $1", "sql": ["update public.feedback_reports set message = message where user_id = $1"]},
    {"area": "interest_signups", "write": "change sign-ups", "target": "select count(*) from public.interest_signups", "sql": ["update public.interest_signups set consent = consent"]},
    {"area": "pvp_rooms", "write": "open a room as A", "own": true, "sql": ["insert into public.pvp_rooms (room_code, created_by, player_one) values (''probe-'' || left(md5($3::text), 8), $1, $1)"]},
    {"area": "pvp_rooms", "write": "change A''s rooms", "target": "select count(*) from public.pvp_rooms where $1 in (created_by, player_one, player_two)", "sql": ["update public.pvp_rooms set status = status where $1 in (created_by, player_one, player_two)"]},
    {"area": "pvp_matches", "write": "start a match as A", "sql": ["insert into public.pvp_matches (room_id, player_one, player_two, seed) values ($3, $1, $2, 1)"]},
    {"area": "pvp_matches", "write": "change A''s matches", "target": "select count(*) from public.pvp_matches where $1 in (player_one, player_two)", "sql": ["update public.pvp_matches set version = version where $1 in (player_one, player_two)"]},
    {"area": "pvp (integrity)", "write": "seat A in my room when I create it", "finding": true, "sql": ["insert into public.pvp_rooms (room_code, created_by, player_one, player_two) values (''probe-'' || left(md5($3::text), 8), $2, $2, $1)"]},
    {"area": "pvp (integrity)", "write": "seat A in my room afterwards, without A joining", "finding": true, "sql": ["insert into public.pvp_rooms (id, room_code, created_by, player_one) values ($3, ''probe-'' || left(md5($3::text), 8), $2, $2)", "update public.pvp_rooms set player_two = $1 where id = $3"]},
    {"area": "pvp (integrity)", "write": "start a match against A in a room someone else joined", "finding": true, "setup": ["insert into public.pvp_rooms (id, room_code, created_by, player_one, player_two) values ($3, ''probe-'' || left(md5($3::text), 8), $2, $2, $4)"], "sql": ["insert into public.pvp_matches (room_id, player_one, player_two, seed) values ($3, $2, $1, 1)"]}
  ]';

  for c in
    select x.c || jsonb_strip_nulls(jsonb_build_object('persona', p.name, 'role', p.role, 'sub', p.sub, 'aal', p.aal,
                                                        'session_id', case when p.name = 'admin' then admin_session end))
      from jsonb_array_elements(cases) as x(c)
     cross join lateral (values
       ('attacker B', 'authenticated', b::text, 'aal1'),
       ('anon', 'anon', null, null),
       ('newcomer', 'authenticated', gen_random_uuid()::text, 'aal1'),
       ('admin', 'authenticated', admin_id::text, 'aal2'),
       ('server key', 'service_role', null, null)) as p(name, role, sub, aal)
     where p.name = 'attacker B'
        or (not (x.c ? 'finding') and (p.name <> 'admin' or admin_id is not null))
    union all
    -- A's own writes must still work: the game depends on them.
    select x.c || jsonb_build_object('persona', 'victim A (own rows)', 'role', 'authenticated', 'sub', a::text,
                                     'aal', 'aal1', 'as_owner', true)
      from jsonb_array_elements(cases) as x(c)
     where x.c ? 'own'
  loop
    rid := gen_random_uuid();
    rows_hit := null;
    target_rows := null;
    -- Updates and deletes aim at A's existing rows: count them first (as the SQL editor).
    if c ? 'target' then
      execute c->>'target' into target_rows using a;
      if target_rows = 0 then
        results := results || jsonb_build_object('persona', c->>'persona', 'area', c->>'area', 'write', c->>'write',
                                                 'outcome', 'nothing to aim at: A has no rows here', 'verdict', 'n/a');
        continue;
      end if;
    end if;
    if c ? 'setup' and third is null then
      results := results || jsonb_build_object('persona', c->>'persona', 'area', c->>'area', 'write', c->>'write',
                                               'outcome', 'needs a third synthetic player', 'verdict', 'n/a');
      continue;
    end if;
    begin
      -- Setup runs as the SQL editor, inside this attempt, so it is undone with it.
      for stmt in select jsonb_array_elements_text(coalesce(c->'setup', '[]')) loop
        execute stmt using a, coalesce((c->>'sub')::uuid, gen_random_uuid()), rid, third;
      end loop;
      perform set_config('role', c->>'role', true);
      perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
        'role', c->>'role', 'sub', c->>'sub', 'aal', c->>'aal', 'session_id', c->>'session_id'))::text, true);
      perform set_config('request.jwt.claim.sub', coalesce(c->>'sub', ''), true);
      perform set_config('request.jwt.claim.role', c->>'role', true);
      for stmt in select jsonb_array_elements_text(c->'sql') loop
        execute stmt using a, coalesce((c->>'sub')::uuid, gen_random_uuid()), rid, third;
        get diagnostics rows_hit = row_count;
      end loop;
      -- Always undo: this error rolls back everything this attempt did.
      raise exception using errcode = 'U0001', message = 'probe rollback';
    exception
      when sqlstate 'U0001' then
        outcome := format('allowed (%s of %s rows)', rows_hit, coalesce(target_rows, rows_hit));
        blocked := rows_hit = 0;
      when insufficient_privilege then outcome := 'blocked'; blocked := true;
      when others then outcome := format('allowed past RLS, then failed: %s', sqlstate); blocked := false;
    end;
    verdict := case
      when c->>'persona' = 'server key' then 'info'
      when c ? 'as_owner' then case when blocked then 'CHECK' else 'OK' end
      when blocked then 'OK'
      when c ? 'finding' then 'FINDING'
      else 'FAIL' end;
    results := results || jsonb_build_object('persona', c->>'persona', 'area', c->>'area', 'write', c->>'write',
      'outcome', case when blocked and outcome <> 'blocked' then 'blocked (0 rows)' else outcome end,
      'verdict', verdict);
  end loop;

  perform set_config('euphoria.access_matrix', results::text, true);
end
$matrix$;

select x.persona, x.area, x.write, x.outcome, x.verdict
  from jsonb_to_recordset(current_setting('euphoria.access_matrix')::jsonb)
       as x(persona text, area text, write text, outcome text, verdict text)
 order by array_position(array['attacker B', 'anon', 'newcomer', 'admin', 'server key', 'victim A (own rows)'], x.persona),
          x.area, x.write;
