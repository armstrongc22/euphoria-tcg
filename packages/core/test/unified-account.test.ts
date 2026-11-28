// @vitest-environment node
/**
 * One EUPHORIA account for the TCG beta and the manga platform, proved on a real
 * Postgres (PGlite) built the way the shared Supabase project is:
 *   - Supabase's roles and broad default grants;
 *   - supabase/staging/tcg_baseline.sql: the hand-made TCG tables and RLS policies
 *     as documented in apps/web/README.md (checked equal below), plus `profiles`;
 *   - the repo's TCG migrations (PvP, feedback, PvP grants), in order;
 *   - then the manga migration.
 *
 * It also runs the read-only SQL-editor scripts (supabase/verify/manga_preflight.sql
 * and schema_capture.sql) and the proposed service_role hardening
 * (supabase/proposed/tcg_tables_read_only_for_service_role.sql).
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const MANGA_FILE = "20261126170000_manga_platform.sql";
const MANGA = read(`supabase/migrations/${MANGA_FILE}`);
const TCG_MIGRATIONS = readdirSync(path.join(ROOT, "supabase/migrations"))
  .filter((f) => f.endsWith(".sql") && f < MANGA_FILE)
  .sort()
  .map((f) => read(`supabase/migrations/${f}`));
const PREFLIGHT = read("supabase/verify/manga_preflight.sql");
const CAPTURE = read("supabase/verify/schema_capture.sql");
const BASELINE = read("supabase/staging/tcg_baseline.sql");
const SERVICE_ROLE_READ_ONLY = read("supabase/proposed/tcg_tables_read_only_for_service_role.sql");
const sqlBlocks = (md: string) => [...md.matchAll(/^[ \t]*```sql\r?\n([\s\S]*?)^[ \t]*```/gm)].map((m) => m[1]!);
const TCG_README_SQL = sqlBlocks(read("apps/web/README.md"));
const SITE_README_SQL = sqlBlocks(read("apps/site/README.md")).filter((b) => /interest_signups/.test(b));

const PLAYER = "11111111-1111-1111-1111-111111111111"; // a TCG player who later reads the manga
const OTHER = "22222222-2222-2222-2222-222222222222";
const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TCG_TABLES = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks"];
const ALL_TCG_AND_SITE = [...TCG_TABLES, "feedback_reports", "pvp_rooms", "pvp_matches", "interest_signups"];
const MATCH_STATS = "lives_left_player, lives_left_opponent, warriors_summoned_player, warriors_summoned_opponent, direct_attacks_player, direct_attacks_opponent";

type Row = Record<string, unknown>;

async function asUser(db: PGlite, sub: string | null, aal = "aal1"): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', $1, false)", [sub ? JSON.stringify({ sub, aal }) : ""]);
  await db.exec(sub ? "set role authenticated;" : "reset role;");
}

async function code(db: PGlite, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.query(sql, params);
    return "";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
}

async function count(db: PGlite, sql: string, params: unknown[] = []): Promise<number> {
  return (await db.query<{ n: number }>(sql, params)).rows[0]!.n;
}

/** An empty Supabase project: roles, default grants, a minimal auth schema. */
async function supabaseShell(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (
      id uuid primary key, email text,
      created_at timestamptz not null default now(), last_sign_in_at timestamptz
    );
    create or replace function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid
    $$;
    create or replace function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
  `);
  return db;
}

/** The shared beta project as it stands today, before any manga object exists. */
async function tcgProject(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(BASELINE);
  for (const migration of TCG_MIGRATIONS) await db.exec(migration);
  await db.exec(`
    insert into auth.users (id, email, last_sign_in_at) values
      ('${PLAYER}', 'player@example.com', now()), ('${OTHER}', 'other@example.com', now()),
      ('${ADMIN}', 'admin@example.com', now());
    insert into public.profiles (id, email, selected_faction) values
      ('${PLAYER}', 'player@example.com', 'Monk'), ('${OTHER}', 'other@example.com', 'Dwarf');
    insert into public.owned_cards (user_id, card_slug, card_name, faction, card_type) values
      ('${PLAYER}', 'monk-reward-1', 'Reward One', 'Monk', 'Warrior'),
      ('${OTHER}', 'dwarf-reward-1', 'Reward Two', 'Dwarf', 'Item');
    insert into public.match_history (user_id, player_faction, opponent_faction, winner, result, turns, ${MATCH_STATS})
      values ('${PLAYER}', 'Monk', 'Dwarf', 'Monk', 'win', 9, 2, 0, 5, 3, 4, 1);
    insert into public.reward_events (user_id, player_faction, chosen_slug, option_slugs, milestone, tier)
      values ('${PLAYER}', 'Monk', 'monk-reward-1', array['monk-reward-1'], 5, 1);
    insert into public.active_decks (user_id, faction, cards) values ('${PLAYER}', 'Monk', '[]');
  `);
  return db;
}

/** Runs the preflight as the SQL editor does: the whole file as one multi-statement script. */
async function preflight(db: PGlite, script = PREFLIGHT): Promise<Row[]> {
  await asUser(db, null);
  const results = await db.exec(script);
  return results.filter((r) => r.fields.some((f) => f.name === "verdict")).at(-1)!.rows as Row[];
}

/** Everything that defines a TCG table's behaviour: columns, constraints, indexes, RLS, policies, grants. */
async function tcgShape(db: PGlite, tables: string[] = TCG_TABLES): Promise<unknown> {
  await asUser(db, null);
  const q = async (sql: string) => (await db.query(sql, [tables])).rows;
  return {
    columns: await q(`select table_name, column_name, data_type, is_nullable, column_default
      from information_schema.columns where table_schema='public' and table_name = any($1) order by 1, 2`),
    constraints: await q(`select conrelid::regclass::text t, conname, pg_get_constraintdef(oid) d
      from pg_constraint where conrelid::regclass::text = any(select 'public.' || unnest($1::text[])) order by 1, 2`),
    indexes: await q(`select tablename, indexname, indexdef from pg_indexes
      where schemaname='public' and tablename = any($1) order by 1, 2`),
    rls: await q(`select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and relname = any($1) order by 1`),
    policies: await q(`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies
      where schemaname='public' and tablename = any($1) order by 1, 2`),
    grants: await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants
      where table_schema='public' and table_name = any($1) order by 1, 2, 3`),
  };
}

async function rowCounts(db: PGlite): Promise<Record<string, number>> {
  await asUser(db, null);
  const out: Record<string, number> = {};
  for (const t of TCG_TABLES) out[t] = await count(db, `select count(*)::int n from public.${t}`);
  return out;
}

const listIn = (sql: string, cte: string) => {
  const body = sql.split(`${cte}(name) as (values`)[1]!.split(/\n\),/)[0]!;
  return [...body.matchAll(/\('([a-z_0-9]+)'\)/g)].map((m) => m[1]!).sort();
};

describe("manga_preflight.sql", { timeout: 30_000 }, () => {
  it("lists exactly the tables, named indexes and functions the migration creates", () => {
    const uniq = (xs: string[]) => [...new Set(xs)].sort();
    const tables = uniq([...MANGA.matchAll(/create table if not exists public\.([a-z_0-9]+)/gi)].map((m) => m[1]!));
    const indexes = uniq([...MANGA.matchAll(/create (?:unique )?index if not exists ([a-z_0-9]+)/gi)].map((m) => m[1]!));
    const functions = uniq([...MANGA.matchAll(/create or replace function public\.([a-z_0-9]+)/gi)].map((m) => m[1]!));
    expect(listIn(PREFLIGHT, "manga_relations")).toEqual(uniq([...tables, ...indexes]));
    expect(listIn(PREFLIGHT, "manga_functions")).toEqual(functions);
  });

  it("contains no statement that writes", () => {
    const code = PREFLIGHT.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(insert|update|delete|create|alter|drop|grant|revoke|truncate|comment|do|copy|call|vacuum|analyze|lock|nextval|setval)\b/i);
    // Exactly two statements: the read-only switch, then one SELECT.
    expect(code.split(";").map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+/)[0]!.toLowerCase()))
      .toEqual(["set", "with"]);
  });

  it("makes its own script a read-only transaction, so Postgres rejects any write", async () => {
    const db = await tcgProject();
    const rows = await preflight(db);
    expect(rows.find((r) => r.step === 0)).toMatchObject({ detail: "on", verdict: "info" });
    // A write appended to the same script fails with read_only_sql_transaction.
    await asUser(db, null);
    const err = await db.exec(`${PREFLIGHT}\ncreate table public.should_not_exist (x int);`).then(() => "", (e) => e.code);
    expect(err).toBe("25006");
    expect(await count(db, "select count(*)::int n from pg_class where relname = 'should_not_exist'")).toBe(0);
  });

  it("also runs inside an explicit read-only transaction (psql, or a cautious operator)", async () => {
    const db = await tcgProject();
    const rows = await preflight(db, `begin transaction read only;\n${PREFLIGHT}\nrollback;`);
    expect(rows.find((r) => r.step === 0)!.detail).toBe("on");
    expect(rows.filter((r) => r.verdict === "STOP")).toEqual([]);
  });

  it("finds no conflict on the TCG project, then recognises the manga objects once applied", async () => {
    const db = await tcgProject();
    const before = await preflight(db);
    expect(before.filter((r) => r.verdict === "STOP")).toEqual([]);
    const fingerprints = (rows: Row[]) => rows.filter((r) => r.kind === "TCG fingerprint");
    for (const r of fingerprints(before)) {
      expect(String(r.detail), String(r.object)).toMatch(/^RLS on; [1-9]\d* policies/);
    }
    expect(before.find((r) => r.step === 7)!.detail).toMatch(/^not applied yet/);
    expect(before.find((r) => r.step === 5)!.detail).toMatch(/^3 accounts; last sign-in \d{4}-/);

    await asUser(db, null);
    await db.exec(MANGA);
    const after = await preflight(db);
    expect(fingerprints(after)).toEqual(fingerprints(before));
    expect(after.find((r) => r.step === 7)!.detail).toMatch(/^already applied/);
    const stopped = after.filter((r) => r.verdict === "STOP").map((r) => String(r.object).replace(/\(.*$/, ""));
    expect([...new Set(stopped)].sort()).toEqual(
      [...listIn(PREFLIGHT, "manga_relations"), ...listIn(PREFLIGHT, "manga_functions")].sort(),
    );
  });

  it("stops on a hand-made object that the migration would silently keep or replace", async () => {
    const db = await tcgProject();
    await db.exec(`
      create table public.subscriptions (id serial primary key, plan text);
      create function public.is_admin() returns boolean language sql as $$ select true $$;
    `);
    const stop = (await preflight(db)).filter((r) => r.verdict === "STOP").map((r) => r.object);
    expect(stop).toEqual(["subscriptions", "is_admin()"]);
  });
});

describe("one EUPHORIA account across the TCG and the manga", { timeout: 30_000 }, () => {
  let db: PGlite;
  let shapeBefore: unknown;
  let countsBefore: Record<string, number>;

  // Boots Postgres and builds both schemas, which takes several seconds under a parallel run.
  beforeAll(async () => {
    db = await tcgProject();
    shapeBefore = await tcgShape(db);
    countsBefore = await rowCounts(db);
    await asUser(db, null);
    await db.exec(MANGA);
    await db.exec(`insert into public.app_admins (user_id) values ('${ADMIN}');`);
  }, 30_000);

  it("leaves every TCG table, policy, grant and row exactly as it was", async () => {
    expect(await tcgShape(db)).toEqual(shapeBefore);
    expect(await rowCounts(db)).toEqual(countsBefore);
  });

  it("keeps the TCG's own-row rules working for a signed-in player", async () => {
    await asUser(db, PLAYER);
    expect(await count(db, "select count(*)::int n from public.owned_cards")).toBe(1);
    expect(await count(db, "select count(*)::int n from public.profiles")).toBe(1);
    expect(await code(db, `insert into public.match_history (user_id, player_faction, opponent_faction, winner, result, turns, ${MATCH_STATS})
      values ($1, 'Monk', 'Surfer', 'Surfer', 'loss', 7, 0, 1, 4, 4, 0, 3)`, [PLAYER])).toBe("");
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug, card_name, faction, card_type)
      values ($1, 'x', 'X', 'Dwarf', 'Item')`, [OTHER])).toBe("42501");
    expect(await code(db, `insert into public.active_decks (user_id, faction, cards) values ($1, 'Monk', '[]')
      on conflict (user_id, faction) do update set cards = excluded.cards, updated_at = now()`, [PLAYER])).toBe("");
  });

  it("lets the same account hold Premium with no second sign-up", async () => {
    await asUser(db, null);
    expect((await db.query<{ v: boolean }>("select public.has_premium_access($1, false) v", [PLAYER])).rows[0]!.v).toBe(false);
    await db.exec(`insert into public.access_grants (user_id, kind, reason) values ('${PLAYER}', 'complimentary', 'beta player')`);
    expect((await db.query<{ v: boolean }>("select public.has_premium_access($1, false) v", [PLAYER])).rows[0]!.v).toBe(true);
    expect((await db.query<{ v: boolean }>("select public.has_premium_access($1, false) v", [OTHER])).rows[0]!.v).toBe(false);
    // The player's TCG collection is still theirs alone, Premium or not.
    await asUser(db, PLAYER);
    expect(await count(db, "select count(*)::int n from public.owned_cards")).toBe(1);
    expect(await count(db, "select count(*)::int n from public.access_grants")).toBe(1);
  });

  it("gives a manga admin no reach into other players' TCG data", async () => {
    await asUser(db, ADMIN, "aal2");
    expect((await db.query<{ v: boolean }>("select public.is_admin() v")).rows[0]!.v).toBe(true);
    for (const t of TCG_TABLES) {
      expect(await count(db, `select count(*)::int n from public.${t}`), t).toBe(0);
    }
  });

  it("deletes TCG and manga rows together when an account is deleted", async () => {
    await asUser(db, null);
    await db.exec(`delete from auth.users where id = '${OTHER}'`);
    for (const t of ["owned_cards", "profiles"]) {
      expect(await count(db, `select count(*)::int n from public.${t} where ${t === "profiles" ? "id" : "user_id"} = $1`, [OTHER])).toBe(0);
    }
    expect(await count(db, "select count(*)::int n from public.access_grants where user_id = $1", [OTHER])).toBe(0);
  });
});

/** Runs a whole read-only SQL-editor script and returns the rows of its final SELECT. */
async function script(db: PGlite, sql: string): Promise<Row[]> {
  await asUser(db, null);
  return (await db.exec(sql)).at(-1)!.rows as Row[];
}

const stripStringsAndComments = (sql: string) => sql.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
const WRITES = /\b(insert|update|delete|create|alter|drop|grant|revoke|truncate|comment|do|copy|call|vacuum|analyze|lock|nextval|setval|refresh)\b/i;

describe("supabase/staging/tcg_baseline.sql", { timeout: 30_000 }, () => {
  it("reproduces the tables documented in the READMEs exactly", async () => {
    const fromBaseline = await supabaseShell();
    await fromBaseline.exec(BASELINE);
    const fromReadme = await supabaseShell();
    for (const block of [...TCG_README_SQL, ...SITE_README_SQL]) await fromReadme.exec(block);
    const tables = ["match_history", "owned_cards", "reward_events", "active_decks", "interest_signups"];
    expect(await tcgShape(fromBaseline, tables)).toEqual(await tcgShape(fromReadme, tables));
  });

  it("refuses any project that already has TCG tables or accounts, so it can never touch production", async () => {
    const db = await tcgProject();
    await expect(db.exec(BASELINE)).rejects.toThrow(/TCG tables already exist/);
    await db.exec("rollback;"); // the SQL editor discards the failed script the same way
    expect(await count(db, "select count(*)::int n from public.owned_cards")).toBe(2);
    const withUsers = await supabaseShell();
    await withUsers.exec(`insert into auth.users (id, email) values ('${PLAYER}', 'player@example.com');`);
    await expect(withUsers.exec(BASELINE)).rejects.toThrow(/already has accounts/);
    await withUsers.exec("rollback;");
    expect(await count(withUsers, "select count(*)::int n from pg_class where relname = 'owned_cards'")).toBe(0);
  });
});

describe("supabase/verify/schema_capture.sql", { timeout: 30_000 }, () => {
  it("contains no statement that writes", () => {
    const code = stripStringsAndComments(CAPTURE);
    expect(code).not.toMatch(WRITES);
    expect(code.split(";").map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s+/)[0]!.toLowerCase()))
      .toEqual(["set", "with"]);
  });

  it("runs read-only and rejects an appended write", async () => {
    const db = await tcgProject();
    const rows = await script(db, CAPTURE);
    expect(rows.find((r) => r.step === 0)).toMatchObject({ definition: "on", verdict: "info" });
    await asUser(db, null);
    const err = await db.exec(`${CAPTURE}\ncreate table public.should_not_exist (x int);`).then(() => "", (e) => e.code);
    expect(err).toBe("25006");
  });

  it("describes every column, policy, function and grant, and no row data", async () => {
    const db = await tcgProject();
    const rows = await script(db, CAPTURE);
    const of = (kind: string) => rows.filter((r) => r.kind === kind);
    await asUser(db, null);
    expect(of("column").length).toBe(await count(db,
      `select count(*)::int n from information_schema.columns where table_schema = 'public'`));
    expect(of("policy").length).toBe(await count(db, `select count(*)::int n from pg_policies where schemaname = 'public'`));
    expect(of("policy").find((r) => r.object === "match_history.match_history_select_own")!.definition)
      .toBe("as permissive for select to public using ((auth.uid() = user_id))");
    expect(of("relation").find((r) => r.object === "owned_cards")!.definition).toMatch(/^table; owner \w+; RLS on$/);
    expect(of("column").find((r) => r.object === "owned_cards.007 source")!.definition).toBe("text not null default 'reward'::text");
    expect(of("constraint").find((r) => r.object === "owned_cards.owned_cards_user_id_fkey")!.definition)
      .toBe("FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE");
    const pvp = of("function").find((r) => String(r.object).startsWith("join_pvp_room("))!;
    expect(pvp.definition).toMatch(/SECURITY DEFINER/);
    expect(pvp.definition).toMatch(/CREATE OR REPLACE FUNCTION public\.join_pvp_room/);
    expect(of("table grants").map((r) => r.object)).toContain("owned_cards -> service_role");
    // Structure only: no seeded value appears anywhere in the output.
    const text = JSON.stringify(rows);
    for (const value of ["player@example.com", "monk-reward-1", "Reward One", PLAYER]) expect(text).not.toContain(value);
    expect(rows.filter((r) => r.verdict === "REVIEW")).toEqual([]);
  });

  it("flags definitions that look private, so they can be checked before sharing", async () => {
    const db = await tcgProject();
    await db.exec(`create policy "owner_reads_all" on public.owned_cards for select using (auth.jwt()->>'email' = 'owner@example.com');`);
    const flagged = (await script(db, CAPTURE)).filter((r) => r.verdict === "REVIEW").map((r) => r.object);
    expect(flagged).toEqual(["owned_cards.owner_reads_all"]);
  });
});

describe("proposed: TCG tables read-only for service_role", { timeout: 30_000 }, () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await tcgProject();
    await asUser(db, null);
    await db.exec(MANGA);
    await db.exec(SERVICE_ROLE_READ_ONLY);
  }, 30_000);

  const asService = async () => {
    await asUser(db, null);
    await db.exec("set role service_role;");
  };

  it("stops every server key from writing player data, but not from reading it", async () => {
    await asService();
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug, card_name, faction, card_type)
      values ('${PLAYER}', 'forged', 'Forged', 'Monk', 'Warrior')`)).toBe("42501");
    expect(await code(db, `update public.profiles set selected_faction = 'Dwarf'`)).toBe("42501");
    expect(await code(db, `delete from public.reward_events`)).toBe("42501");
    expect(await code(db, `truncate public.active_decks`)).toBe("42501");
    expect(await code(db, `insert into public.interest_signups (email, consent) values ('x@example.com', true)`)).toBe("42501");
    expect(await count(db, "select count(*)::int n from public.owned_cards")).toBe(2);
  });

  it("leaves the manga Worker's own writes working", async () => {
    await asService();
    expect(await code(db, `insert into public.reader_accounts (user_id) values ('${PLAYER}') on conflict do nothing`)).toBe("");
    expect(await code(db, `insert into public.access_grants (user_id, kind, reason) values ('${PLAYER}', 'complimentary', 'test')`)).toBe("");
    expect((await db.query<{ ok: boolean }>(`select public.has_premium_access('${PLAYER}'::uuid, false) ok`)).rows[0]!.ok).toBe(true);
  });

  it("leaves players' own-row writes and the progression reset working", async () => {
    await asUser(db, PLAYER);
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug, card_name, faction, card_type)
      values ('${PLAYER}', 'monk-reward-2', 'Reward Three', 'Monk', 'Item')`)).toBe("");
    expect(await code(db, `delete from public.match_history where user_id = '${PLAYER}'`)).toBe("");
  });

  it("still deletes a player's TCG rows when their account is deleted (cascades run as the table owner)", async () => {
    await asUser(db, null);
    await db.exec(`
      do $$ begin create role auth_admin_sim nologin; exception when duplicate_object then null; end $$;
      grant usage on schema auth to auth_admin_sim;
      grant select, delete on auth.users to auth_admin_sim;
      set role auth_admin_sim;
      delete from auth.users where id = '${OTHER}';
      reset role;
    `);
    for (const t of ["profiles", "owned_cards"]) {
      const col = t === "profiles" ? "id" : "user_id";
      expect(await count(db, `select count(*)::int n from public.${t} where ${col} = '${OTHER}'`), t).toBe(0);
    }
  });

  it("changes only the grants fingerprint of the TCG tables", async () => {
    const fresh = await tcgProject();
    const before = (await preflight(fresh)).filter((r) => r.kind === "TCG fingerprint");
    await asUser(fresh, null);
    await fresh.exec(SERVICE_ROLE_READ_ONLY);
    const after = (await preflight(fresh)).filter((r) => r.kind === "TCG fingerprint");
    const noGrants = (rows: Row[]) => rows.map((r) => String(r.detail).replace(/; grants \w+$/, ""));
    expect(noGrants(after)).toEqual(noGrants(before));
    expect(after.map((r) => r.detail)).not.toEqual(before.map((r) => r.detail));
    expect(ALL_TCG_AND_SITE.length).toBe(after.length);
  });
});
