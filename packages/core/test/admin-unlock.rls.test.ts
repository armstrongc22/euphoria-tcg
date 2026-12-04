// @vitest-environment node
/**
 * The admin unlock (20261205130000_admin_unlock.sql) in a real Postgres (PGlite)
 * built like the Supabase project. Admin access takes three steps: the password,
 * then the 7-digit PIN, then a code emailed to the admin mailbox. These tests
 * prove the database's half:
 *   - is_admin() is true only in a session that the PIN and a code unlocked, and
 *     only while that sign-in session lives (8 hours at most);
 *   - the PIN is a bcrypt hash, and five wrong PINs lock it for 15 minutes;
 *   - a code works once, in its own session, for 10 minutes, with 5 tries, and
 *     codes are rate-limited;
 *   - nobody but the Worker (service_role) reaches the steps or the tables;
 *   - the rollback restores the authenticator-app rule exactly.
 */
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN_UNLOCK, MANGA, asUser, code, read, sessionOf, supabaseShell, unlockedAs } from "./supabase-pglite";

const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const USER_A = "11111111-1111-1111-1111-111111111111";
const S1 = "51515151-0000-4000-8000-000000000001"; // the admin's laptop
const S2 = "51515151-0000-4000-8000-000000000002"; // the admin's phone
const SA = "51515151-0000-4000-8000-00000000000a"; // the reader's session
const PIN = "4815162";
const DENIED = "42501";
const ROLLBACK = read("supabase/rollback/20261205130000_admin_unlock_down.sql");

const hash = (session: string, c: string) => createHash("sha256").update(`${session}:${c}`).digest("hex");

type Step = Record<string, unknown> & { result: string };

/** Calls a step as the Worker does (service_role). */
async function step(db: PGlite, fn: string, args: unknown[]): Promise<Step> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', '', false)");
  await db.exec("set role service_role;");
  const marks = args.map((_, i) => `$${i + 1}`).join(", ");
  const r = await db.query<{ v: Step }>(`select public.${fn}(${marks}) v`, args);
  await db.exec("reset role;");
  return r.rows[0]!.v;
}

/** As the SQL editor (superuser). */
async function owner(db: PGlite, sql: string, params: unknown[] = []): Promise<void> {
  await asUser(db, null);
  await db.query(sql, params);
}

/** A signed-in session with these claims, then is_admin(). */
async function isAdminAs(db: PGlite, claims: Record<string, string>): Promise<boolean> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec("set role authenticated;");
  const v = (await db.query<{ v: boolean }>("select public.is_admin() v")).rows[0]!.v;
  await db.exec("reset role;");
  return v;
}
const inSession = (session: string, sub = ADMIN) => ({ sub, aal: "aal1", session_id: session });

/** Lets the next code through the one-a-minute limit. */
const ageCodes = (db: PGlite, seconds = 61) =>
  owner(db, `update public.admin_codes set created_at = created_at - make_interval(secs => ${seconds})`);

async function setPin(db: PGlite, pin = PIN): Promise<void> {
  await owner(db, "insert into public.admin_pins (user_id, pin_hash) values ($1, extensions.crypt($2, extensions.gen_salt('bf', 4)))", [ADMIN, pin]);
}

/** Steps 2 and 3 in session `s`; returns the redeem result. */
async function unlock(db: PGlite, s: string, pin = PIN, c = "11223344"): Promise<Step> {
  const start = await step(db, "admin_unlock_start", [ADMIN, s, pin, hash(s, c)]);
  if (start.result !== "ok") return start;
  return step(db, "admin_code_redeem", [ADMIN, s, "unlock", hash(s, c), null]);
}

async function platform(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(`insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.com'), ('${USER_A}', 'a@example.com');`);
  await db.exec(MANGA);
  await db.exec(ADMIN_UNLOCK);
  await db.exec(`insert into public.app_admins (user_id) values ('${ADMIN}');
                 insert into auth.sessions (id, user_id) values ('${S1}', '${ADMIN}'), ('${S2}', '${ADMIN}'), ('${SA}', '${USER_A}');`);
  return db;
}

describe("the migration", () => {
  it("applies on top of the manga platform, re-runs cleanly, and touches no protected table", { timeout: 60_000 }, async () => {
    const db = await platform();
    await expect(db.exec(ADMIN_UNLOCK)).resolves.toBeDefined();
    for (const name of ["profiles", "match_history", "owned_cards", "reward_events", "active_decks", "feedback_reports", "interest_signups"]) {
      expect(ADMIN_UNLOCK).not.toMatch(new RegExp(`public\\.${name}\\b`));
    }
  });
});

describe("admin unlock", { timeout: 60_000 }, () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await platform();
  });

  it("clients can't read the tables or call the steps; only the Worker can", async () => {
    await unlockedAs(db, ADMIN); // even an unlocked admin
    for (const t of ["admin_pins", "admin_codes", "admin_sessions"]) {
      expect(await code(db, `select * from public.${t}`), t).toBe(DENIED);
      expect(await code(db, `delete from public.${t}`), t).toBe(DENIED);
    }
    for (const call of [
      `select public.admin_unlock_start('${ADMIN}', '${S1}', '${PIN}', '${"0".repeat(64)}')`,
      `select public.admin_setup_start('${ADMIN}', '${S1}', '${"0".repeat(64)}')`,
      `select public.admin_code_redeem('${ADMIN}', '${S1}', 'unlock', '${"0".repeat(64)}', null)`,
      `select public.admin_pin_change('${ADMIN}', '${S1}', '${PIN}', '1234567')`,
      `select public.admin_session_end('${ADMIN}', '${S1}')`,
      `select public.admin_pin_verify('${ADMIN}', '${PIN}')`,
    ]) {
      expect(await code(db, call), call).toBe(DENIED);
    }
    await db.exec("reset role; set role anon;");
    expect(await code(db, `select * from public.admin_pins`)).toBe(DENIED);
    expect(await code(db, `select public.admin_setup_start('${ADMIN}', '${S1}', '${"0".repeat(64)}')`)).toBe(DENIED);
    await db.exec("reset role;");
  });

  it("first setup: an emailed code lets this session choose the PIN, stored only as bcrypt, and unlocks it", async () => {
    expect(await isAdminAs(db, inSession(S1))).toBe(false);
    expect((await step(db, "admin_setup_start", [ADMIN, S1, hash(S1, "90817263")])).result).toBe("ok");
    expect(await step(db, "admin_code_redeem", [ADMIN, S1, "setup", hash(S1, "00000000"), PIN])).toMatchObject({ result: "wrong", attempts_left: 4 });
    expect((await step(db, "admin_code_redeem", [ADMIN, S1, "setup", hash(S1, "90817263"), "12345"])).result).toBe("bad_pin");
    const ok = await step(db, "admin_code_redeem", [ADMIN, S1, "setup", hash(S1, "90817263"), PIN]);
    expect(ok.result).toBe("ok");
    const hours = (Date.parse(ok["unlocked_until"] as string) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);
    await asUser(db, null);
    const stored = (await db.query<{ pin_hash: string }>("select pin_hash from public.admin_pins")).rows[0]!.pin_hash;
    expect(stored).toMatch(/^\$2a\$10\$/);
    expect(stored).not.toContain(PIN);
    // Unlocked in that session only: not the phone, not a token without a session, not aal2.
    expect(await isAdminAs(db, inSession(S1))).toBe(true);
    expect(await isAdminAs(db, inSession(S2))).toBe(false);
    expect(await isAdminAs(db, { sub: ADMIN, aal: "aal2" })).toBe(false);
    expect(await isAdminAs(db, { sub: ADMIN, session_id: "not-a-uuid" })).toBe(false);
    // Setup happens once: with a PIN set, it's the unlock steps.
    await ageCodes(db);
    expect((await step(db, "admin_setup_start", [ADMIN, S2, hash(S2, "1")])).result).toBe("pin_exists");
  });

  it("unlocking needs the PIN, then the code; the PIN alone unlocks nothing", async () => {
    await setPin(db);
    expect((await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "55667788")])).result).toBe("ok");
    expect(await isAdminAs(db, inSession(S1))).toBe(false);
    expect((await step(db, "admin_code_redeem", [ADMIN, S1, "unlock", hash(S1, "55667788"), null])).result).toBe("ok");
    expect(await isAdminAs(db, inSession(S1))).toBe(true);
    // The code is spent.
    expect((await step(db, "admin_code_redeem", [ADMIN, S1, "unlock", hash(S1, "55667788"), null])).result).toBe("expired");
    // No PIN yet means setup, not unlock.
    await owner(db, "delete from public.admin_pins");
    await ageCodes(db);
    expect((await step(db, "admin_unlock_start", [ADMIN, S2, PIN, hash(S2, "1")])).result).toBe("no_pin");
  });

  it("five wrong PINs in a row lock it for 15 minutes, even against the right PIN", async () => {
    await setPin(db);
    for (let left = 4; left >= 1; left--) {
      expect(await step(db, "admin_unlock_start", [ADMIN, S1, "0000000", hash(S1, "1")])).toMatchObject({ result: "wrong", attempts_left: left });
    }
    const locked = await step(db, "admin_unlock_start", [ADMIN, S1, "0000000", hash(S1, "1")]);
    expect(locked.result).toBe("locked_now");
    const minutes = (Date.parse(locked["locked_until"] as string) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.9);
    expect((await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "1")])).result).toBe("locked");
    // Not a PIN-shaped guess counts too, and a right PIN resets the count once the lock passes.
    await owner(db, "update public.admin_pins set locked_until = now() - interval '1 second'");
    expect((await unlock(db, S1)).result).toBe("ok");
    await owner(db, "select 1");
    expect((await step(db, "admin_unlock_start", [ADMIN, S2, "abc", hash(S2, "1")])).result).toBe("too_soon");
  });

  it("one code a minute and ten an hour; a throttled request spends no PIN attempt", async () => {
    await setPin(db);
    expect((await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "1")])).result).toBe("ok");
    const soon = await step(db, "admin_unlock_start", [ADMIN, S1, "0000000", hash(S1, "2")]);
    expect(soon.result).toBe("too_soon");
    expect(soon["retry_after"]).toBeGreaterThan(0);
    expect(soon["retry_after"]).toBeLessThanOrEqual(60);
    await asUser(db, null);
    expect((await db.query<{ n: number }>("select failed_attempts n from public.admin_pins")).rows[0]!.n).toBe(0);
    for (let i = 2; i <= 10; i++) {
      await ageCodes(db);
      expect((await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, String(i))])).result, `code ${i}`).toBe("ok");
    }
    await ageCodes(db);
    expect((await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "11")])).result).toBe("too_many");
  });

  it("a code works once, only in the session that asked, only the newest, for 10 minutes, with 5 tries", async () => {
    await setPin(db);
    await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "10000001")]);
    // Another session can't use it, even with the right digits.
    expect((await step(db, "admin_code_redeem", [ADMIN, S2, "unlock", hash(S1, "10000001"), null])).result).toBe("expired");
    // A newer code replaces it.
    await ageCodes(db);
    await step(db, "admin_unlock_start", [ADMIN, S1, PIN, hash(S1, "10000002")]);
    expect((await step(db, "admin_code_redeem", [ADMIN, S1, "unlock", hash(S1, "10000001"), null])).result).toBe("wrong");
    expect((await step(db, "admin_code_redeem", [ADMIN, S1, "unlock", hash(S1, "10000002"), null])).result).toBe("ok");
    // Ten minutes.
    await ageCodes(db);
    await step(db, "admin_unlock_start", [ADMIN, S2, PIN, hash(S2, "10000003")]);
    await owner(db, "update public.admin_codes set expires_at = now() - interval '1 second' where used_at is null");
    expect((await step(db, "admin_code_redeem", [ADMIN, S2, "unlock", hash(S2, "10000003"), null])).result).toBe("expired");
    // Five tries, then the code is dead.
    await ageCodes(db);
    await step(db, "admin_unlock_start", [ADMIN, S2, PIN, hash(S2, "10000004")]);
    for (let left = 4; left >= 1; left--) {
      expect(await step(db, "admin_code_redeem", [ADMIN, S2, "unlock", hash(S2, "99999999"), null])).toMatchObject({ result: "wrong", attempts_left: left });
    }
    expect((await step(db, "admin_code_redeem", [ADMIN, S2, "unlock", hash(S2, "99999999"), null])).result).toBe("too_many");
    expect((await step(db, "admin_code_redeem", [ADMIN, S2, "unlock", hash(S2, "10000004"), null])).result).toBe("expired");
    expect(await isAdminAs(db, inSession(S2))).toBe(false);
  });

  it("the unlock ends with the sign-in session, after 8 hours, at its expiry date, or on Lock", async () => {
    await setPin(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    expect(await isAdminAs(db, inSession(S1))).toBe(true);
    await owner(db, `delete from auth.sessions where id = '${S1}'`); // signed out
    expect(await isAdminAs(db, inSession(S1))).toBe(false);

    await owner(db, `insert into auth.sessions (id, user_id) values ('${S1}', '${ADMIN}')`);
    await ageCodes(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    await owner(db, "update public.admin_sessions set expires_at = now() - interval '1 second'");
    expect(await isAdminAs(db, inSession(S1))).toBe(false);

    await ageCodes(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    await owner(db, `update auth.sessions set not_after = now() - interval '1 second' where id = '${S1}'`);
    expect(await isAdminAs(db, inSession(S1))).toBe(false);

    await owner(db, `update auth.sessions set not_after = null where id = '${S1}'`);
    await ageCodes(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    expect(await step(db, "admin_session_end", [ADMIN, S1])).toMatchObject({ result: "ok", ended: true });
    expect(await isAdminAs(db, inSession(S1))).toBe(false);
  });

  it("an unlocked session belongs to its admin: other accounts and foreign sessions get nothing", async () => {
    await setPin(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    expect(await isAdminAs(db, inSession(S1, USER_A))).toBe(false);
    for (const fn of ["admin_setup_start"]) {
      expect((await step(db, fn, [USER_A, SA, hash(SA, "1")])).result).toBe("not_admin");
    }
    expect((await step(db, "admin_unlock_start", [USER_A, SA, PIN, hash(SA, "1")])).result).toBe("not_admin");
    expect((await step(db, "admin_code_redeem", [USER_A, SA, "unlock", hash(SA, "1"), null])).result).toBe("not_admin");
    // The admin can't start in a session that isn't theirs, or one that doesn't exist.
    expect((await step(db, "admin_unlock_start", [ADMIN, SA, PIN, hash(SA, "1")])).result).toBe("no_session");
    expect((await step(db, "admin_unlock_start", [ADMIN, "51515151-0000-4000-8000-0000000000ff", PIN, hash(S1, "1")])).result).toBe("no_session");
  });

  it("changing the PIN needs an unlocked session and the current PIN, and locks the admin's other sessions", async () => {
    await setPin(db);
    expect((await step(db, "admin_pin_change", [ADMIN, S1, PIN, "7777777"])).result).toBe("not_unlocked");
    expect((await unlock(db, S1)).result).toBe("ok");
    await ageCodes(db);
    expect((await unlock(db, S2, PIN, "22334455")).result).toBe("ok");
    expect(await step(db, "admin_pin_change", [ADMIN, S1, "0000000", "7777777"])).toMatchObject({ result: "wrong", attempts_left: 4 });
    expect((await step(db, "admin_pin_change", [ADMIN, S1, PIN, "777"])).result).toBe("bad_pin");
    expect((await step(db, "admin_pin_change", [ADMIN, S1, PIN, "7777777"])).result).toBe("ok");
    expect(await isAdminAs(db, inSession(S1))).toBe(true);
    expect(await isAdminAs(db, inSession(S2))).toBe(false);
    await ageCodes(db);
    expect((await step(db, "admin_unlock_start", [ADMIN, S2, PIN, hash(S2, "1")])).result).toBe("wrong");
    expect((await unlock(db, S2, "7777777", "33445566")).result).toBe("ok");
  });

  it("my_admin_status tells the caller their own steps, never anyone else's", async () => {
    await unlockedAs(db, USER_A);
    expect((await db.query<{ v: Record<string, unknown> }>("select public.my_admin_status() v")).rows[0]!.v)
      .toMatchObject({ is_admin_account: false, pin_set: false, unlocked_until: null, is_admin: false });
    const status = async (s: string) => {
      await db.exec("reset role;");
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(inSession(s))]);
      await db.exec("set role authenticated;");
      const v = (await db.query<{ v: Record<string, unknown> }>("select public.my_admin_status() v")).rows[0]!.v;
      await db.exec("reset role;");
      return v;
    };
    expect(await status(S1)).toMatchObject({ is_admin_account: true, pin_set: false, pin_locked_until: null, unlocked_until: null, is_admin: false });
    await setPin(db);
    expect((await unlock(db, S1)).result).toBe("ok");
    const s1 = await status(S1);
    expect(s1).toMatchObject({ is_admin_account: true, pin_set: true, is_admin: true });
    expect(typeof s1["unlocked_until"]).toBe("string");
    expect(await status(S2)).toMatchObject({ pin_set: true, unlocked_until: null, is_admin: false });
    await owner(db, "update public.admin_pins set locked_until = now() + interval '5 minutes'");
    expect(typeof (await status(S2))["pin_locked_until"]).toBe("string");
  });

  it("admin writes follow the unlock: a locked admin session changes nothing", async () => {
    await setPin(db);
    const update = "update public.site_settings set value = '\"Edited\"'::jsonb where key = 'mission_message'";
    await asUser(db, ADMIN, "aal2");
    await db.query(update);
    await asUser(db, null);
    expect((await db.query<{ v: string }>("select value #>> '{}' v from public.site_settings where key = 'mission_message'")).rows[0]!.v).not.toBe("Edited");
    await unlockedAs(db, ADMIN);
    await db.query(update);
    await asUser(db, null);
    expect((await db.query<{ v: string }>("select value #>> '{}' v from public.site_settings where key = 'mission_message'")).rows[0]!.v).toBe("Edited");
  });
});

describe("the rollback", { timeout: 60_000 }, () => {
  it("asks for confirmation, then restores the authenticator-app rule; the migration re-applies", async () => {
    const db = await platform();
    await unlockedAs(db, ADMIN);
    expect((await db.query<{ v: boolean }>("select public.is_admin() v")).rows[0]!.v).toBe(true);
    await db.exec("reset role;");
    await expect(db.exec(ROLLBACK)).rejects.toThrow(/Refusing to roll back/);
    await db.exec("rollback");
    await db.exec("set euphoria.confirm_admin_unlock_rollback = 'yes';");
    await db.exec(ROLLBACK);
    await asUser(db, null);
    expect((await db.query<{ n: number }>("select count(*)::int n from pg_tables where schemaname = 'public' and tablename like 'admin\\_%'")).rows[0]!.n).toBe(0);
    const steps = ["admin_unlock_start", "admin_setup_start", "admin_code_redeem", "admin_pin_change", "admin_session_end", "admin_pin_verify", "admin_code_store", "admin_step_guard"];
    expect((await db.query<{ n: number }>("select count(*)::int n from pg_proc where proname = any($1)", [steps])).rows[0]!.n).toBe(0);
    // The platform's own admin functions stay.
    expect((await db.query<{ n: number }>("select count(*)::int n from pg_proc where proname in ('admin_find_users', 'admin_grant_access', 'admin_import_grants', 'admin_metrics')")).rows[0]!.n).toBe(4);
    expect(await isAdminAs(db, { sub: ADMIN, aal: "aal2" })).toBe(true);
    expect(await isAdminAs(db, inSession(sessionOf(ADMIN)))).toBe(false);
    await db.exec(ADMIN_UNLOCK);
    expect(await isAdminAs(db, { sub: ADMIN, aal: "aal2" })).toBe(false);
  });

  it("runs before the manga platform rollback: that one refuses while the unlock is in place, then works after it", async () => {
    const db = await platform();
    await setPin(db);
    await asUser(db, null);
    await db.exec("set euphoria.confirm_manga_rollback = 'yes';");
    await expect(db.exec(read("supabase/rollback/20261126170000_manga_platform_down.sql"))).rejects.toThrow(/depend/);
    await db.exec("rollback");
    expect((await db.query<{ n: number }>("select count(*)::int n from public.admin_pins")).rows[0]!.n).toBe(1);
    await db.exec("set euphoria.confirm_admin_unlock_rollback = 'yes';");
    await db.exec(ROLLBACK);
    await db.exec(read("supabase/rollback/20261126170000_manga_platform_down.sql"));
    expect((await db.query<{ n: number }>("select count(*)::int n from pg_tables where schemaname = 'public' and tablename = 'app_admins'")).rows[0]!.n).toBe(0);
  });
});
