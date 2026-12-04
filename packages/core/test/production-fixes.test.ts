/**
 * The fixes approved for staging, prepared for production (docs/production-fixes.md):
 * supabase/proposed/production/<fix>.sql (the migration) and <fix>_down.sql (its
 * manual rollback). Proved here on Postgres, against the production-equivalent
 * schema (classic default privileges, staging's baseline, every migration):
 *
 *   1. the production migration leaves exactly the database state the approved
 *      staging file left (policies, triggers, functions, every grant), so what
 *      staging tested is what production gets;
 *   2. it applies on a project with real accounts, where the staging file refuses;
 *   3. it refuses a project that lacks the objects it changes;
 *   4. the rollback refuses without its confirmation setting, then restores the
 *      state before the migration exactly, and the migration applies again after it.
 *
 * The behaviour of each fix is proved where its staging file is tested
 * (access-matrix, server-permissions, unified-account); (1) carries that over.
 * The admin_find_users change gets its own behaviour test at the end.
 */
import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { ADMIN_UNLOCK, asUser, code, MANGA, read, supabaseShell, tcgSchema, unlockedAs } from "./supabase-pglite";

const FIXES = [
  {
    name: "PvP integrity (SR-8)",
    staging: "supabase/proposed/pvp_integrity.sql",
    up: "supabase/proposed/production/pvp_integrity.sql",
    down: "supabase/proposed/production/pvp_integrity_down.sql",
    confirm: "euphoria.confirm_pvp_integrity_rollback",
  },
  {
    name: "TCG tables read-only for service_role (SR-2)",
    staging: "supabase/proposed/tcg_tables_read_only_for_service_role.sql",
    up: "supabase/proposed/production/tcg_tables_read_only_for_service_role.sql",
    down: "supabase/proposed/production/tcg_tables_read_only_for_service_role_down.sql",
    confirm: "euphoria.confirm_service_role_read_only_rollback",
  },
  {
    name: "admin_find_users returns cancel_at",
    staging: "supabase/proposed/admin_find_users_cancel_at.sql",
    up: "supabase/proposed/production/admin_find_users_cancel_at.sql",
    down: "supabase/proposed/production/admin_find_users_cancel_at_down.sql",
    confirm: "euphoria.confirm_admin_find_users_rollback",
  },
].map((f) => ({ ...f, stagingSql: read(f.staging), upSql: read(f.up), downSql: read(f.down) }));

/** Production's schema: the TCG baseline, the TCG migrations and the manga migration. */
async function productionLike(): Promise<PGlite> {
  const db = await tcgSchema();
  await db.exec(MANGA);
  await db.exec(ADMIN_UNLOCK);
  return db;
}

/** Everything these fixes can change in schema public, as comparable text. */
async function snapshot(db: PGlite): Promise<Record<string, string[]>> {
  const rows = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows.map((r) => JSON.stringify(r));
  return {
    policies: await rows(`select tablename, policyname, cmd, roles::text as roles, qual, with_check
                            from pg_policies where schemaname = 'public' order by 1, 2`),
    triggers: await rows(`select c.relname, t.tgname, pg_get_triggerdef(t.oid) as def
                            from pg_trigger t join pg_class c on c.oid = t.tgrelid
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname = 'public' and not t.tgisinternal order by 1, 2`),
    functions: await rows(`select p.oid::regprocedure::text as sig, md5(pg_get_functiondef(p.oid)) as def,
                                  p.proacl::text as acl, p.prosecdef as definer
                             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                            where n.nspname = 'public' order by 1`),
    relations: await rows(`select c.relname, c.relkind, c.relacl::text as acl, c.relrowsecurity as rls
                             from pg_class c join pg_namespace n on n.oid = c.relnamespace
                            where n.nspname = 'public' and c.relkind in ('r', 'v', 'S') order by 1`),
    columns: await rows(`select c.relname, a.attname, a.attacl::text as acl
                           from pg_attribute a join pg_class c on c.oid = a.attrelid
                           join pg_namespace n on n.oid = c.relnamespace
                          where n.nspname = 'public' and a.attacl is not null order by 1, 2`),
  };
}

const REAL_ACCOUNT = `insert into auth.users (id, email) values (gen_random_uuid(), 'someone@gmail.com');`;

describe.each(FIXES)("$name, prepared for production", (fix) => {
  it("the production migration leaves exactly the state the approved staging file left", { timeout: 60_000 }, async () => {
    const staging = await productionLike();
    await staging.exec(fix.stagingSql);
    const prod = await productionLike();
    await prod.exec(fix.upSql);
    expect(await snapshot(prod)).toEqual(await snapshot(staging));
  });

  it("applies on a project with real accounts, where the staging file refuses", { timeout: 60_000 }, async () => {
    const db = await productionLike();
    await db.exec(REAL_ACCOUNT);
    await expect(db.exec(fix.stagingSql)).rejects.toThrow(/Approved for staging only/);
    await db.exec("rollback");
    const before = await snapshot(db);
    await db.exec(fix.upSql);
    expect(await snapshot(db)).not.toEqual(before);
  });

  it("refuses a project without the objects it changes", { timeout: 60_000 }, async () => {
    const empty = await supabaseShell();
    await expect(empty.exec(fix.upSql)).rejects.toThrow(/Refusing: .*(missing)/);
  });

  it("the rollback asks for confirmation, then restores the state before exactly; the migration re-applies", { timeout: 60_000 }, async () => {
    const db = await productionLike();
    const before = await snapshot(db);
    await db.exec(fix.upSql);
    const after = await snapshot(db);
    await expect(db.exec(fix.downSql)).rejects.toThrow(/Refusing to roll back/);
    await db.exec("rollback");
    expect(await snapshot(db)).toEqual(after);
    await db.exec(`set ${fix.confirm} = 'yes';`);
    await db.exec(fix.downSql);
    expect(await snapshot(db)).toEqual(before);
    await db.exec(fix.upSql);
    expect(await snapshot(db)).toEqual(after);
  });
});

describe("admin_find_users after the fix", { timeout: 60_000 }, () => {
  it("returns cancel_at to an unlocked admin, and still refuses everyone else", async () => {
    const db = await productionLike();
    const admin = "00000000-0000-4000-8000-0000000000a1";
    const reader = "00000000-0000-4000-8000-0000000000b2";
    await db.exec(`
      insert into auth.users (id, email) values ('${admin}', 'admin@example.com'), ('${reader}', 'reader@example.com');
      insert into public.app_admins (user_id) values ('${admin}');
      insert into public.subscriptions (stripe_subscription_id, user_id, stripe_customer_id, livemode, status,
                                        current_period_end, cancel_at_period_end, cancel_at)
      values ('sub_portalcancel', '${reader}', 'cus_x', false, 'active',
              '2027-11-29T00:00:00Z', false, '2027-11-29T00:00:00Z');
    `);
    await db.exec(read("supabase/proposed/production/admin_find_users_cancel_at.sql"));

    await unlockedAs(db, admin);
    const rows = (await db.query<{ email: string; cancel_at_period_end: boolean; cancel_at: string | Date | null }>(
      "select email, cancel_at_period_end, cancel_at from public.admin_find_users('reader@', false)")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cancel_at_period_end).toBe(false);
    expect(new Date(rows[0]!.cancel_at as string).toISOString()).toBe("2027-11-29T00:00:00.000Z");

    await asUser(db, admin, "aal1");
    expect(await code(db, "select * from public.admin_find_users('', false)")).toBe("42501");
    await asUser(db, reader, "aal2");
    expect(await code(db, "select * from public.admin_find_users('', false)")).toBe("42501");
    await db.exec("reset role;");
    await db.exec("set role anon;");
    expect(await code(db, "select * from public.admin_find_users('', false)")).toBe("42501");
    await db.exec("reset role;");
  });
});
