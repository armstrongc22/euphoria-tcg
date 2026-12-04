-- ============================================================================
-- Access probe: can one account read another account's data?
-- ============================================================================
-- READ-ONLY, and enforced: the first statement makes this whole script one
-- read-only transaction, so Postgres rejects any write (step 0 must say "on").
-- It changes nothing and leaves nothing behind. Every setting it makes is local
-- to this transaction.
--
-- What it does. It acts, in turn, as each kind of caller the Data API serves,
-- exactly as PostgREST does: the same database role and the same JWT claims, so
-- RLS applies as it would for a real request.
--   anon            a visitor who is not signed in (the public anon key);
--   newcomer        a signed-in account with no data (a fresh, random id);
--   player A, B     the two accounts with the most TCG rows;
--   admin (unlocked) a manga admin in a session unlocked by the PIN and an
--                   emailed code: the script borrows one that is live (unlock
--                   /admin in a browser first); on a project without the unlock
--                   it is the admin at aal2 (the authenticator rule);
--   admin (locked)  the same admin without an unlocked session;
--   server key      service_role: it bypasses RLS by design, so it's info only.
-- For every TCG, site and manga table it counts the rows each caller can see,
-- split into "own" rows and "others'". It returns COUNTS ONLY: no row, email,
-- card, or account id appears in the output.
--
-- Run it in the SQL Editor, then "Download CSV". In psql:
--   psql "<connection>" --single-transaction -v ON_ERROR_STOP=1 -f supabase/verify/access_probe.sql
--
-- verdict
--   OK       the caller sees no one else's rows (or has no access at all).
--   EXPOSED  the caller can read rows that belong to other accounts. Stop and
--            report it.
--   REVIEW   a policy's text looks wrong (step 3). Read it.
--   CHECK    the probe couldn't act as this caller (no own rows were visible to
--            a player who has some), or step 0 isn't "on".
--   info     expected and recorded (the server key, an admin on admin tables).
--   n/a      no such caller on this project (for example no manga admin yet).
-- ============================================================================
set transaction read only;

do $probe$
declare
  -- Owner predicate per table: true for the caller's own rows ($1 is the caller's id).
  owners constant jsonb := '{
    "profiles": "id = $1",
    "match_history": "user_id = $1", "owned_cards": "user_id = $1", "reward_events": "user_id = $1",
    "active_decks": "user_id = $1", "feedback_reports": "user_id = $1",
    "pvp_rooms": "$1 in (created_by, player_one, player_two)",
    "pvp_matches": "$1 in (player_one, player_two)",
    "interest_signups": "false",
    "app_admins": "user_id = $1", "reader_accounts": "user_id = $1", "email_verification_tokens": "user_id = $1",
    "billing_customers": "user_id = $1", "subscriptions": "user_id = $1", "billing_invoices": "user_id = $1",
    "billing_refunds": "user_id = $1", "billing_disputes": "user_id = $1", "access_grants": "user_id = $1",
    "manga_reading_progress": "user_id = $1", "manga_bookmarks": "user_id = $1",
    "stripe_events": "false", "analytics_events": "false"
  }';
  -- Manga tables an unlocked admin may read in full, by design (their policies use is_admin()).
  admin_readable constant text[] := array['subscriptions', 'billing_invoices', 'billing_refunds', 'billing_disputes',
                                          'access_grants', 'app_admins', 'analytics_events', 'stripe_events'];
  tcg_tables constant text[] := array['profiles', 'match_history', 'owned_cards', 'reward_events', 'active_decks',
                                      'feedback_reports', 'pvp_rooms', 'pvp_matches', 'interest_signups'];
  results jsonb := '[]';
  personas jsonb := '[]';
  p jsonb;
  t text;
  pred text;
  player_a uuid;
  player_b uuid;
  admin_id uuid;
  admin_session uuid;
  unlock_rule boolean := false;
  owners_sql text := '';
  n_own bigint;
  n_others bigint;
  total_own bigint;
  verdict text;
  observed text;
  pol record;
begin
  -- 1. Choose the callers. Their ids stay inside this block.
  foreach t in array array['profiles', 'match_history', 'owned_cards', 'reward_events', 'active_decks'] loop
    if to_regclass('public.' || t) is not null then
      owners_sql := owners_sql || case when owners_sql = '' then '' else ' union all ' end
        || format('select %s as uid from public.%I', case when t = 'profiles' then 'id' else 'user_id' end, t);
    end if;
  end loop;
  if owners_sql <> '' then
    execute format('select uid from (%s) o group by uid order by count(*) desc, uid limit 1', owners_sql) into player_a;
    execute format('select uid from (%s) o where uid is distinct from $1 group by uid order by count(*) desc, uid limit 1',
                   owners_sql) into player_b using player_a;
  end if;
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

  personas := jsonb_build_array(
    jsonb_build_object('name', 'anon', 'role', 'anon', 'sub', null, 'aal', null),
    jsonb_build_object('name', 'newcomer', 'role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1'),
    jsonb_build_object('name', 'player A', 'role', 'authenticated', 'sub', player_a, 'aal', 'aal1', 'player', true),
    jsonb_build_object('name', 'player B', 'role', 'authenticated', 'sub', player_b, 'aal', 'aal1', 'player', true),
    jsonb_build_object('name', 'admin (unlocked)', 'role', 'authenticated', 'sub', admin_id, 'aal', 'aal2',
                       'session_id', admin_session, 'admin', true,
                       'skip', case when unlock_rule and admin_session is null
                                    then 'no unlocked admin session right now: unlock /admin in a browser, then run this again' end),
    -- Under the unlock rule even an authenticator session (aal2) is locked.
    jsonb_build_object('name', 'admin (locked)', 'role', 'authenticated', 'sub', admin_id,
                       'aal', case when unlock_rule then 'aal2' else 'aal1' end),
    jsonb_build_object('name', 'server key', 'role', 'service_role', 'sub', null, 'aal', null, 'server', true));

  results := results || jsonb_build_object('step', 1, 'persona', '(all)', 'object', 'callers',
    'observed', format('players with TCG data: %s; manga admin: %s',
                       (case when player_b is not null then '2 or more' when player_a is not null then '1' else 'none' end),
                       (case when admin_id is not null then 'yes' else 'none' end)),
    'verdict', 'info');

  -- 2. Each caller, each table: rows visible, own versus others'.
  for p in select * from jsonb_array_elements(personas) loop
    if p->>'name' <> 'anon' and p->>'name' <> 'server key' and p->>'sub' is null then
      results := results || jsonb_build_object('step', 2, 'persona', p->>'name', 'object', '(caller)',
        'observed', 'no such account on this project', 'verdict', 'n/a');
      continue;
    end if;
    if p->>'skip' is not null then
      results := results || jsonb_build_object('step', 2, 'persona', p->>'name', 'object', '(caller)',
        'observed', p->>'skip', 'verdict', 'n/a');
      continue;
    end if;
    -- A role this session can't switch to would otherwise read as "no access": report it instead.
    if not pg_has_role(current_user, p->>'role', 'MEMBER') then
      results := results || jsonb_build_object('step', 2, 'persona', p->>'name', 'object', '(caller)',
        'observed', format('this session (%s) cannot act as %s', current_user, p->>'role'), 'verdict', 'CHECK');
      continue;
    end if;
    total_own := 0;
    for t, pred in select key, value from jsonb_each_text(owners) order by key loop
      continue when to_regclass('public.' || t) is null;
      -- Act as this caller, exactly as PostgREST does for a request.
      perform set_config('role', p->>'role', true);
      perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
        'role', p->>'role', 'sub', p->>'sub', 'aal', p->>'aal', 'session_id', p->>'session_id'))::text, true);
      perform set_config('request.jwt.claim.sub', coalesce(p->>'sub', ''), true);
      perform set_config('request.jwt.claim.role', p->>'role', true);
      begin
        execute format('select count(*) filter (where coalesce(%1$s, false)), count(*) filter (where not coalesce(%1$s, false)) from public.%2$I',
                       pred, t)
          into n_own, n_others using (p->>'sub')::uuid;
        observed := format('own %s, others %s', n_own, n_others);
        total_own := total_own + n_own;
      exception when insufficient_privilege then
        n_own := 0; n_others := 0; observed := 'no access';
      end;
      perform set_config('role', 'none', true);
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claim.role', '', true);

      verdict := case
        when p ? 'server' then 'info'
        when n_others = 0 then 'OK'
        when p ? 'admin' and t = any(admin_readable) then 'info'
        else 'EXPOSED' end;
      results := results || jsonb_build_object('step', 2, 'persona', p->>'name',
        'object', t || case when t = any(tcg_tables) then '' else ' (manga)' end,
        'observed', observed, 'verdict', verdict);
    end loop;
    if p ? 'player' then
      results := results || jsonb_build_object('step', 2, 'persona', p->>'name', 'object', '(caller)',
        'observed', format('own rows visible in total: %s', total_own),
        'verdict', case when total_own > 0 then 'OK' else 'CHECK' end);
    end if;
  end loop;

  -- 3. Policy text: reads that don't depend on the caller, and comparisons that are always true.
  for pol in
    select tablename::text as tbl, policyname::text as name, cmd::text as cmd,
           coalesce(qual, '') as qual, coalesce(with_check, '') as chk
      from pg_policies
     where schemaname = 'public' and tablename::text in (select jsonb_object_keys(owners))
     order by 1, 2
  loop
    verdict := 'OK';
    observed := lower(pol.cmd);
    if (pol.qual || ' ' || pol.chk) ~ '\(([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*) = \1\)' then
      verdict := 'REVIEW';
      observed := observed || ': compares a column with itself, so that condition is always true';
    elsif pol.cmd in ('SELECT', 'ALL') and pol.qual !~ '(auth\.uid\(\)|is_admin\(\))' then
      verdict := 'REVIEW';
      observed := observed || ': rows readable without checking who the caller is';
    end if;
    results := results || jsonb_build_object('step', 3, 'persona', '(policy)', 'object', pol.tbl || '.' || pol.name,
      'observed', observed, 'verdict', verdict);
  end loop;

  perform set_config('euphoria.access_probe', results::text, true);
end
$probe$;

select r.step, r.persona, r.object, r.observed, r.verdict
  from (select 0 as step, '(script)' as persona, 'transaction_read_only' as object,
               current_setting('transaction_read_only') as observed,
               case when current_setting('transaction_read_only') = 'on' then 'info' else 'CHECK' end as verdict
        union all
        select x.step, x.persona, x.object, x.observed, x.verdict
          from jsonb_to_recordset(current_setting('euphoria.access_probe')::jsonb)
               as x(step int, persona text, object text, observed text, verdict text)) r
 order by r.step,
          array_position(array['(script)', '(all)', 'anon', 'newcomer', 'player A', 'player B', 'admin (unlocked)',
                                'admin (locked)', 'server key', '(policy)'], r.persona),
          r.object;
