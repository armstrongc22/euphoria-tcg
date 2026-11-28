// @vitest-environment node
/**
 * One EUPHORIA account for the TCG beta and the manga platform, proved on a real
 * Postgres (PGlite) built the way the shared Supabase project is:
 *   - Supabase's roles and broad default grants;
 *   - the TCG tables and RLS policies exactly as documented in apps/web/README.md
 *     (the SQL blocks are run as written), plus `profiles` from its column table;
 *   - the repo's TCG migrations (PvP, feedback, PvP grants), in order;
 *   - then the manga migration.
 *
 * It also runs supabase/verify/manga_preflight.sql, the read-only check to run in
 * the SQL editor before the migration first reaches a real project.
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
const sqlBlocks = (md: string) => [...md.matchAll(/^[ \t]*```sql\r?\n([\s\S]*?)^[ \t]*```/gm)].map((m) => m[1]!);
const TCG_README_SQL = sqlBlocks(read("apps/web/README.md"));
const SITE_README_SQL = sqlBlocks(read("apps/site/README.md")).filter((b) => /interest_signups/.test(b));

const PLAYER = "11111111-1111-1111-1111-111111111111"; // a TCG player who later reads the manga
const OTHER = "22222222-2222-2222-2222-222222222222";
const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TCG_TABLES = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks"];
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

/** The shared beta project as it stands today, before any manga object exists. */
async function tcgProject(): Promise<PGlite> {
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

    -- profiles, from the column table in apps/web/README.md
    create table public.profiles (
      id uuid primary key references auth.users (id) on delete cascade,
      email text, selected_faction text,
      created_at timestamptz not null default now(), updated_at timestamptz
    );
    alter table public.profiles enable row level security;
    create policy "profiles_select_own" on public.profiles for select using (auth.uid() = id);
    create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
    create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);
  `);
  for (const block of [...TCG_README_SQL, ...SITE_README_SQL, ...TCG_MIGRATIONS]) await db.exec(block);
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

async function preflight(db: PGlite): Promise<Row[]> {
  await asUser(db, null);
  return (await db.query<Row>(PREFLIGHT)).rows;
}

/** Everything that defines a TCG table's behaviour: columns, constraints, indexes, RLS, policies, grants. */
async function tcgShape(db: PGlite): Promise<unknown> {
  await asUser(db, null);
  const q = async (sql: string) => (await db.query(sql, [TCG_TABLES])).rows;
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

  it("is read-only", () => {
    const code = PREFLIGHT.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\b(insert|update|delete|create|alter|drop|grant|revoke|truncate|comment|do)\b\s/i);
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
