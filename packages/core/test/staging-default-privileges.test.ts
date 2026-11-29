/**
 * supabase/staging/default_privileges.sql makes a NEW ("secure by default")
 * Supabase project grant what production grants. Found on staging 2026-11-29:
 * new projects give the API roles only TRUNCATE/REFERENCES/TRIGGER on new
 * tables and no EXECUTE on new functions, so the PvP tables, feedback_reports
 * and touch_updated_at() came out without production's grants.
 *
 * Proof here, on Postgres: a project with those secure defaults, plus this
 * file, plus the baseline and every migration, ends with exactly the grants of
 * the production-equivalent schema, whether the file runs first or afterwards
 * as a repair; it never undoes the approved service_role read-only fix; and it
 * refuses a project with a real account.
 */
import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { BASELINE, MANGA, read, supabaseShell, TCG_MIGRATIONS, tcgSchema } from "./supabase-pglite";

const FILE = read("supabase/staging/default_privileges.sql");
const READ_ONLY = read("supabase/proposed/tcg_tables_read_only_for_service_role.sql");

/** What a new project's defaults looked like on staging (observed through the schema capture). */
async function secureByDefaultShell(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(`
    alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
    alter default privileges in schema public grant truncate, references, trigger on tables to anon, authenticated, service_role;
    alter default privileges in schema public revoke all on functions from anon, authenticated, service_role;
    alter default privileges revoke execute on functions from public;
    alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
  `);
  return db;
}

async function build(db: PGlite): Promise<void> {
  await db.exec(BASELINE);
  for (const m of TCG_MIGRATIONS) await db.exec(m);
  await db.exec(MANGA);
}

const ROLES = "('anon', 'authenticated', 'service_role')";
/** Every grant to the three API roles in schema public: tables, columns, functions, sequences. */
async function grants(db: PGlite): Promise<string[]> {
  const q = async (sql: string) => (await db.query<{ g: string }>(sql)).rows.map((r) => r.g);
  return [
    ...(await q(`select 'table ' || table_name || ' ' || grantee || ' ' || privilege_type as g
                   from information_schema.role_table_grants
                  where table_schema = 'public' and grantee in ${ROLES}`)),
    ...(await q(`select 'column ' || table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type as g
                   from information_schema.role_column_grants
                  where table_schema = 'public' and grantee in ${ROLES}`)),
    ...(await q(`select 'function ' || p.oid::regprocedure::text || ' ' || r.rolname || ' ' || a.privilege_type as g
                   from pg_proc p
                   join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
                   cross join lateral aclexplode(p.proacl) a
                   join pg_roles r on r.oid = a.grantee
                  where r.rolname in ${ROLES}`)),
    ...(await q(`select 'sequence ' || c.relname || ' ' || r.rolname || ' ' || a.privilege_type as g
                   from pg_class c
                   join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
                   cross join lateral aclexplode(c.relacl) a
                   join pg_roles r on r.oid = a.grantee
                  where c.relkind = 'S' and r.rolname in ${ROLES}`)),
  ].sort();
}

describe("staging default privileges (new 'secure by default' projects)", { timeout: 120_000 }, () => {
  it("without the file, a new project differs from production in the PvP, feedback and touch_updated_at grants", async () => {
    const reference = await tcgSchema();
    await reference.exec(MANGA);
    const bare = await secureByDefaultShell();
    await build(bare);
    const ref = await grants(reference);
    const got = await grants(bare);
    const missing = ref.filter((g) => !got.includes(g));
    expect(missing.some((g) => g.startsWith("table pvp_rooms anon"))).toBe(true);
    expect(missing.some((g) => g.startsWith("table feedback_reports service_role"))).toBe(true);
    expect(missing.some((g) => g.startsWith("function touch_updated_at() authenticated"))).toBe(true);
  });

  it("run first, then the baseline and migrations: every grant equals production's", async () => {
    const reference = await tcgSchema();
    await reference.exec(MANGA);
    const db = await secureByDefaultShell();
    await db.exec(FILE);
    await build(db);
    expect(await grants(db)).toEqual(await grants(reference));
  });

  it("run afterwards as a repair (what staging needed): every grant equals production's", async () => {
    const reference = await tcgSchema();
    await reference.exec(MANGA);
    const db = await secureByDefaultShell();
    await build(db);
    await db.exec(FILE);
    expect(await grants(db)).toEqual(await grants(reference));
    await db.exec(FILE); // and running it twice changes nothing
    expect(await grants(db)).toEqual(await grants(reference));
  });

  it("never gives service_role write access back after the approved read-only fix, in either order", async () => {
    const writes = async (db: PGlite) =>
      (await db.query<{ n: number }>(`select count(*)::int as n from information_schema.role_table_grants
        where table_schema = 'public' and grantee = 'service_role'
          and table_name in ('pvp_rooms', 'pvp_matches', 'feedback_reports')
          and privilege_type in ('INSERT', 'UPDATE', 'DELETE')`)).rows[0]?.n;
    // The order staging took: build, this file as a repair, the fix, then this file again.
    const a = await secureByDefaultShell();
    await build(a);
    await a.exec(FILE);
    expect(await writes(a)).toBe(9);
    await a.exec(READ_ONLY);
    expect(await writes(a)).toBe(0);
    await a.exec(FILE);
    expect(await writes(a)).toBe(0);
    // The fix applied before this file ever ran: the repair refuses and changes nothing.
    const b = await secureByDefaultShell();
    await build(b);
    await b.exec(READ_ONLY);
    const before = await grants(b);
    await expect(b.exec(FILE)).rejects.toThrow(/Run this file before the approved fixes/);
    await b.exec("rollback"); // what the SQL editor or psql does when the file stops
    expect(await grants(b)).toEqual(before);
  });

  it("refuses a project with a real account (production)", async () => {
    const db = await secureByDefaultShell();
    await db.exec(`insert into auth.users (id, email) values (gen_random_uuid(), 'someone@gmail.com');`);
    await expect(db.exec(FILE)).rejects.toThrow(/not a new staging project/);
  });
});
