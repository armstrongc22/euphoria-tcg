// @vitest-environment node
/**
 * Who can read or change whose data, on production's exact schema (staging's
 * baseline + the migrations, proved equal to production in
 * production-structure.test.ts), with the manga platform applied.
 *
 * Runs the owner's two scripts as the SQL editor would:
 *   - supabase/verify/access_probe.sql   reads, read-only (safe on production);
 *   - supabase/staging/access_matrix.sql writes, always rolled back, staging only;
 * plus the proposed PvP fix (supabase/proposed/pvp_integrity.sql).
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ADMIN_UNLOCK, asUser, code, count, MANGA, read, tcgSchema, type Row } from "./supabase-pglite";

const PROBE = read("supabase/verify/access_probe.sql");
const MATRIX = read("supabase/staging/access_matrix.sql");
const PVP_FIX = read("supabase/proposed/pvp_integrity.sql");

const A = "11111111-1111-1111-1111-111111111111"; // the player with the most TCG rows
const B = "22222222-2222-2222-2222-222222222222"; // an unrelated player
const C = "33333333-3333-3333-3333-333333333333"; // A's PvP opponent
const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ROOM = "44444444-4444-4444-4444-444444444444";
const STATS = "lives_left_player, lives_left_opponent, warriors_summoned_player, warriors_summoned_opponent, direct_attacks_player, direct_attacks_opponent";
const TABLES = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks", "feedback_reports",
  "pvp_rooms", "pvp_matches", "interest_signups", "access_grants", "app_admins"];

/** Production's TCG schema plus the manga platform, with synthetic players in every table. */
async function sharedProject(): Promise<PGlite> {
  const db = await tcgSchema();
  await db.exec(MANGA);
  await db.exec(`
    insert into auth.users (id, email) values
      ('${A}', 'a@example.com'), ('${B}', 'b@example.com'), ('${C}', 'c@example.com'), ('${ADMIN}', 'admin@example.com');
    insert into public.profiles (id, email, selected_faction) values
      ('${A}', 'a@example.com', 'Monk'), ('${B}', 'b@example.com', 'Dwarf'), ('${C}', 'c@example.com', 'Sonic');
    insert into public.match_history (user_id, player_faction, opponent_faction, winner, result, turns, ${STATS}) values
      ('${A}', 'Monk', 'Dwarf', 'Monk', 'win', 9, 2, 0, 5, 3, 4, 1),
      ('${A}', 'Monk', 'Sonic', 'Sonic', 'loss', 7, 0, 1, 4, 4, 0, 3),
      ('${B}', 'Dwarf', 'Monk', 'Dwarf', 'win', 8, 1, 0, 3, 2, 2, 0);
    insert into public.owned_cards (user_id, card_slug, card_name, faction, card_type) values
      ('${A}', 'monk-reward-1', 'Reward One', 'Monk', 'Warrior');
    insert into public.reward_events (user_id, player_faction, chosen_slug, option_slugs, milestone, tier)
      values ('${A}', 'Monk', 'monk-reward-1', array['monk-reward-1'], 5, '1');
    insert into public.active_decks (user_id, faction, cards) values ('${A}', 'Monk', '[]');
    insert into public.feedback_reports (client_key, user_id, type, message) values (gen_random_uuid(), '${A}', 'bug', 'x');
    insert into public.interest_signups (email, consent) values ('fan@example.com', true);
    insert into public.pvp_rooms (id, room_code, created_by, player_one, player_two, status)
      values ('${ROOM}', 'abcdef', '${A}', '${A}', '${C}', 'active');
    insert into public.pvp_matches (room_id, player_one, player_two, seed) values ('${ROOM}', '${A}', '${C}', 7);
    insert into public.app_admins (user_id) values ('${ADMIN}');
    insert into public.access_grants (user_id, kind, reason) values ('${A}', 'complimentary', 'beta player');
  `);
  return db;
}

/** Runs a whole SQL-editor script and returns the rows of its final SELECT. */
async function run(db: PGlite, sql: string): Promise<Row[]> {
  await asUser(db, null);
  return (await db.exec(sql)).at(-1)!.rows as Row[];
}

async function rowCounts(db: PGlite): Promise<Record<string, number>> {
  await asUser(db, null);
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = await count(db, `select count(*)::int n from public.${t}`);
  return out;
}

const by = (rows: Row[], verdict: string) => rows.filter((r) => r.verdict === verdict);
const label = (r: Row) => `${r.persona} | ${r.object ?? r.area} | ${r.write ?? r.observed}`;

describe("access_probe.sql: who can read whose rows (read-only, for production)", { timeout: 60_000 }, () => {
  let db: PGlite;
  let rows: Row[];
  beforeAll(async () => {
    db = await sharedProject();
    rows = await run(db, PROBE);
  }, 60_000);

  it("runs read-only: step 0 says on, and a write anywhere in it is rejected", async () => {
    expect(rows[0]).toMatchObject({ step: 0, object: "transaction_read_only", observed: "on" });
    const tampered = PROBE.replace("perform set_config('euphoria.access_probe'",
      "insert into public.match_history (user_id) values (null);\n  perform set_config('euphoria.access_probe'");
    expect(tampered).not.toBe(PROBE);
    await asUser(db, null);
    expect(await db.exec(tampered).then(() => "", (e) => e.code)).toBe("25006");
    expect(PROBE.match(/^\s*set transaction read only;/m)?.index).toBeLessThan(PROBE.indexOf("do $probe$"));
  });

  it("finds no table where one account can read another's rows", () => {
    expect(by(rows, "EXPOSED").map(label)).toEqual([]);
    expect(by(rows, "CHECK").map(label)).toEqual([]);
  });

  it("shows the probe really acted as each caller", () => {
    const at = (persona: string, object: string) => rows.find((r) => r.persona === persona && r.object === object)?.observed;
    expect(at("player A", "match_history")).toBe("own 2, others 0");
    expect(at("player A", "pvp_matches")).toBe("own 1, others 0");
    expect(at("player B", "match_history")).toBe("own 1, others 0");
    expect(at("player B", "profiles")).toBe("own 1, others 0");
    expect(at("anon", "profiles")).toBe("own 0, others 0");
    expect(at("anon", "feedback_reports")).toBe("no access");
    expect(at("newcomer", "interest_signups")).toBe("own 0, others 0");
    // The manga admin (here without the unlock tables: the aal2 rule): full billing reads when admin (by design),
    // none otherwise, and no TCG reach either way.
    expect(at("admin (unlocked)", "access_grants (manga)")).toBe("own 0, others 1");
    expect(at("admin (locked)", "access_grants (manga)")).toBe("own 0, others 0");
    expect(at("admin (unlocked)", "match_history")).toBe("own 0, others 0");
    expect(at("server key", "match_history")).toBe("own 0, others 3");
  });

  it("returns counts only: no email, card or account id", () => {
    const text = JSON.stringify(rows);
    for (const value of [A, B, C, ADMIN, "a@example.com", "fan@example.com", "monk-reward-1"]) expect(text).not.toContain(value);
  });

  it("flags the PvP match policy that compares the room with itself", () => {
    expect(by(rows, "REVIEW").map((r) => [r.object, r.observed])).toEqual([
      ["pvp_matches.pvp_matches_insert", "insert: compares a column with itself, so that condition is always true"],
    ]);
  });

  it("reports a policy that leaks rows, both by reading and by its text", async () => {
    await asUser(db, null);
    await db.exec("create policy leak on public.match_history for select using (true);");
    const out = await run(db, PROBE);
    await db.exec("drop policy leak on public.match_history;");
    expect(by(out, "EXPOSED").map((r) => `${r.persona} ${r.object}`)).toEqual([
      "anon match_history", "newcomer match_history", "player A match_history", "player B match_history",
      "admin (unlocked) match_history", "admin (locked) match_history",
    ]);
    expect(by(out, "REVIEW").map((r) => r.object)).toContain("match_history.leak");
  });
});

describe("access_probe.sql with the admin unlock (PIN + emailed code)", { timeout: 60_000 }, () => {
  const SESSION = "5e551000-0000-4000-8000-aaaaaaaaaaaa";
  let db: PGlite;
  beforeAll(async () => {
    db = await sharedProject();
    await asUser(db, null);
    await db.exec(ADMIN_UNLOCK);
  }, 60_000);

  const at = (rows: Row[], persona: string, object: string) =>
    rows.find((r) => r.persona === persona && r.object === object)?.observed;

  it("without a live unlocked session, says so instead of guessing; the locked admin (even at aal2) sees nothing", async () => {
    const rows = await run(db, PROBE);
    expect(by(rows, "EXPOSED").map(label)).toEqual([]);
    expect(by(rows, "CHECK").map(label)).toEqual([]);
    expect(rows.find((r) => r.persona === "admin (unlocked)")).toMatchObject({ verdict: "n/a", observed: expect.stringMatching(/unlock \/admin/) });
    expect(at(rows, "admin (locked)", "access_grants (manga)")).toBe("own 0, others 0");
  });

  it("borrows the admin's live unlocked session, read-only, and sees what an unlocked admin sees", async () => {
    await asUser(db, null);
    await db.exec(`insert into auth.sessions (id, user_id) values ('${SESSION}', '${ADMIN}');
                   insert into public.admin_sessions (session_id, user_id, expires_at) values ('${SESSION}', '${ADMIN}', now() + interval '1 hour');`);
    const rows = await run(db, PROBE);
    expect(by(rows, "EXPOSED").map(label)).toEqual([]);
    expect(at(rows, "admin (unlocked)", "access_grants (manga)")).toBe("own 0, others 1");
    expect(at(rows, "admin (unlocked)", "match_history")).toBe("own 0, others 0");
    expect(at(rows, "admin (locked)", "access_grants (manga)")).toBe("own 0, others 0");
    expect(JSON.stringify(rows)).not.toContain(SESSION);
    // An expired unlock isn't borrowed.
    await asUser(db, null);
    await db.exec(`update public.admin_sessions set expires_at = now() - interval '1 second'`);
    expect((await run(db, PROBE)).find((r) => r.persona === "admin (unlocked)")?.verdict).toBe("n/a");
  });

  it("the staging matrix still finds no cross-account write with the unlocked admin", async () => {
    await asUser(db, null);
    await db.exec(`update public.admin_sessions set expires_at = now() + interval '1 hour'`);
    const rows = await run(db, MATRIX);
    expect(by(rows, "FAIL").map(label)).toEqual([]);
    expect(rows.some((r) => r.persona === "admin")).toBe(true);
  });
});

describe("access_matrix.sql: who can change whose rows (staging only, always rolled back)", { timeout: 60_000 }, () => {
  let db: PGlite;
  let rows: Row[];
  let before: Record<string, number>;
  beforeAll(async () => {
    db = await sharedProject();
    before = await rowCounts(db);
    rows = await run(db, MATRIX);
  }, 60_000);

  it("blocks every cross-account write, keeps players' own writes, and leaves nothing behind", async () => {
    expect(by(rows, "FAIL").map(label)).toEqual([]);
    expect(by(rows, "CHECK").map(label)).toEqual([]);
    expect(rows.filter((r) => r.persona === "victim A (own rows)").every((r) => r.verdict === "OK")).toBe(true);
    expect(rows.filter((r) => r.persona === "attacker B" && r.area === "owned_cards").map((r) => r.outcome))
      .toEqual(["blocked (0 rows)", "blocked (0 rows)", "blocked"]);
    expect(await rowCounts(db)).toEqual(before);
  });

  it("reports the three PvP integrity gaps", () => {
    expect(by(rows, "FINDING").map((r) => r.write)).toEqual([
      "seat A in my room afterwards, without A joining",
      "seat A in my room when I create it",
      "start a match against A in a room someone else joined",
    ]);
  });

  it("shows a seated opponent can't leave a room today (an existing bug the fix neither causes nor changes)", async () => {
    await asUser(db, C);
    // leaveRoom in pvp.ts: RLS's WITH CHECK needs the caller still in the row, so unseating yourself is refused.
    expect(await code(db, `update public.pvp_rooms set player_two = null, player_two_ready = false, status = 'waiting' where id = $1`, [ROOM]))
      .toBe("42501");
  });

  it("refuses to run where any account is real, before trying anything", async () => {
    await asUser(db, null);
    await db.exec(`insert into auth.users (id, email) values (gen_random_uuid(), 'someone@gmail.com');`);
    const withReal = await rowCounts(db);
    await asUser(db, null);
    await expect(db.exec(MATRIX)).rejects.toThrow(/not staging/);
    await db.exec("rollback;");
    expect(await rowCounts(db)).toEqual(withReal);
    await db.exec("delete from auth.users where email = 'someone@gmail.com';");
  });
});

describe("pvp_integrity.sql refuses any project with a real account (approved for staging only)", { timeout: 60_000 }, () => {
  it("stops before changing anything", async () => {
    const db = await sharedProject();
    await asUser(db, null);
    await db.exec(`insert into auth.users (id, email) values (gen_random_uuid(), 'someone@gmail.com');`);
    await expect(db.exec(PVP_FIX)).rejects.toThrow(/not staging\. Approved for staging only/);
    await db.exec("rollback;");
    // The gap is still open: the fix's policy and triggers were never created.
    const insertCheck = (await db.query<{ with_check: string }>(
      "select with_check from pg_policies where schemaname = 'public' and policyname = 'pvp_rooms_insert'")).rows[0]!.with_check;
    expect(insertCheck).not.toMatch(/player_two IS NULL/i);
    expect(await count(db, "select count(*)::int as n from pg_trigger where tgname in ('pvp_rooms_guard', 'pvp_matches_guard')")).toBe(0);
  });
});

describe("proposed: pvp_integrity.sql", { timeout: 60_000 }, () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await sharedProject();
    await asUser(db, null);
    await db.exec(PVP_FIX);
  }, 60_000);

  it("closes all three gaps, and the matrix shows nothing else changed", async () => {
    const rows = await run(db, MATRIX);
    expect(by(rows, "FINDING").map(label)).toEqual([]);
    expect(by(rows, "FAIL").map(label)).toEqual([]);
    expect(by(rows, "CHECK").map(label)).toEqual([]);
    const probe = await run(db, PROBE);
    expect(by(probe, "REVIEW").map(label)).toEqual([]);
    expect(by(probe, "EXPOSED").map(label)).toEqual([]);
  });

  it("keeps the whole PvP flow of packages/core/src/pvp.ts working", async () => {
    const room = "55555555-5555-5555-5555-555555555555";
    // createRoom (A), then joinByCode (B, through the SECURITY DEFINER function).
    await asUser(db, A);
    expect(await code(db, `insert into public.pvp_rooms (id, room_code, created_by, player_one, player_one_ready, player_two_ready, status, expires_at)
      values ($1, 'qwerty', $2, $2, false, false, 'waiting', now() + interval '30 minutes')`, [room, A])).toBe("");
    await asUser(db, B);
    expect(await code(db, "select public.join_pvp_room('qwerty')")).toBe("");
    // setReady with a deck, both sides.
    expect(await code(db, `update public.pvp_rooms set player_two_ready = true, player_two_deck = '{"cards":[]}' where id = $1`, [room])).toBe("");
    await asUser(db, A);
    expect(await code(db, `update public.pvp_rooms set player_one_ready = true, player_one_deck = '{"cards":[]}' where id = $1`, [room])).toBe("");
    // startMatch: insert the match with the room's players, then mark the room active.
    const match = (await db.query<{ id: string }>(`insert into public.pvp_matches (room_id, player_one, player_two, seed, current_player, status, action_log)
      values ($1, $2, $3, 42, $2, 'active', '[]') returning id`, [room, A, B])).rows[0]!.id;
    expect(await code(db, `update public.pvp_rooms set status = 'active', match_id = $2 where id = $1`, [room, match])).toBe("");
    // pushMatch from each side, with the version check, then a finished game.
    expect(await code(db, `update public.pvp_matches set action_log = '[{"t":"end"}]', current_player = $2, version = 1 where id = $1 and version = 0`, [match, B])).toBe("");
    await asUser(db, B);
    expect(await code(db, `update public.pvp_matches set action_log = '[]', current_player = $2, status = 'completed', winner = $3, version = 2
      where id = $1 and version = 1`, [match, A, B])).toBe("");
    // leaveRoom: the seated opponent is refused exactly as today (see the existing bug above); the creator abandons.
    expect(await code(db, `update public.pvp_rooms set player_two = null, player_two_ready = false, status = 'waiting' where id = $1`, [room])).toBe("42501");
    await asUser(db, A);
    expect(await code(db, `update public.pvp_rooms set status = 'abandoned' where id = $1`, [room])).toBe("");
  });

  it("refuses the direct rewrites the gaps relied on", async () => {
    await asUser(db, A);
    expect(await code(db, `update public.pvp_rooms set player_two = $2 where id = $1`, [ROOM, B])).toBe("42501");
    expect(await code(db, `update public.pvp_rooms set created_by = $2 where id = $1`, [ROOM, C])).toBe("42501");
    expect(await code(db, `update public.pvp_matches set player_two = $2 where room_id = $1`, [ROOM, B])).toBe("42501");
    expect(await code(db, `update public.pvp_matches set seed = 1 where room_id = $1`, [ROOM])).toBe("42501");
    expect(await code(db, `insert into public.pvp_rooms (room_code, created_by, player_one, player_two) values ('zzzzzz', $1, $1, $2)`, [A, B])).toBe("42501");
  });
});
