/**
 * A real Postgres (PGlite) built the way the shared Supabase project is, for the
 * database suites: Supabase's API roles and broad default grants, a minimal
 * `auth` schema, then staging's baseline (production's hand-made TCG tables) and
 * the repo's migrations.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

export const MANGA_FILE = "20261126170000_manga_platform.sql";
export const MANGA = read(`supabase/migrations/${MANGA_FILE}`);
export const TCG_MIGRATIONS = readdirSync(path.join(ROOT, "supabase/migrations"))
  .filter((f) => f.endsWith(".sql") && f < MANGA_FILE)
  .sort()
  .map((f) => read(`supabase/migrations/${f}`));
export const BASELINE = read("supabase/staging/tcg_baseline.sql");

export type Row = Record<string, unknown>;

/** Acts as a signed-in user (PostgREST's role and JWT claims), or as the SQL editor (null). */
export async function asUser(db: PGlite, sub: string | null, aal = "aal1"): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', $1, false)", [sub ? JSON.stringify({ sub, aal }) : ""]);
  await db.exec(sub ? "set role authenticated;" : "reset role;");
}

/** The SQLSTATE a statement fails with, or "" when it succeeds. */
export async function code(db: PGlite, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.query(sql, params);
    return "";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
}

export async function count(db: PGlite, sql: string, params: unknown[] = []): Promise<number> {
  return (await db.query<{ n: number }>(sql, params)).rows[0]!.n;
}

/** An empty Supabase project: roles, default grants, a minimal auth schema. */
export async function supabaseShell(): Promise<PGlite> {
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
    -- Supabase's Realtime publication (the PvP migration adds its tables to it).
    do $$ begin
      if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
        create publication supabase_realtime;
      end if;
    end $$;
  `);
  return db;
}

/** The TCG and site schema as production has it: staging's baseline, then the TCG migrations. */
export async function tcgSchema(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(BASELINE);
  for (const migration of TCG_MIGRATIONS) await db.exec(migration);
  return db;
}
