// @vitest-environment node
/**
 * Proves the manual rollback script (supabase/rollback/…_down.sql) is safe:
 * it refuses to run without an explicit confirmation, removes every object
 * the manga migration created, leaves protected tables and their data and
 * privileges untouched, and allows the migration to be re-applied afterwards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const UP = readFileSync(path.join(root, "supabase/migrations/20261126170000_manga_platform.sql"), "utf8");
const DOWN = readFileSync(path.join(root, "supabase/rollback/20261126170000_manga_platform_down.sql"), "utf8");

const TABLES = [
  "app_admins", "reader_accounts", "email_verification_tokens", "billing_customers", "subscriptions",
  "billing_invoices", "billing_refunds", "billing_disputes", "stripe_events", "access_grants", "media_assets",
  "manga_series", "manga_volumes", "manga_arcs", "manga_chapters", "manga_chapter_pages",
  "manga_reading_progress", "manga_bookmarks", "site_settings", "roadmap_items", "analytics_events",
];

async function fresh(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, created_at timestamptz not null default now(), last_sign_in_at timestamptz);
    create or replace function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $$;
    create or replace function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create table public.profiles (id uuid primary key, email text);
    create table public.interest_signups (id uuid primary key default gen_random_uuid(), email text not null);
    grant select, insert on public.interest_signups to anon;
    insert into public.profiles values ('11111111-1111-1111-1111-111111111111', 'a@example.com');
    insert into public.interest_signups (email) values ('fan@example.com');
  `);
  return db;
}

async function names(db: PGlite, kind: "table" | "function"): Promise<string[]> {
  const sql =
    kind === "table"
      ? `select table_name as n from information_schema.tables where table_schema = 'public' order by 1`
      : `select p.proname as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
         where s.nspname = 'public' order by 1`;
  return (await db.query<{ n: string }>(sql)).rows.map((r) => r.n);
}

describe("manga platform rollback script", () => {
  it("refuses to run without the explicit confirmation and changes nothing", async () => {
    const db = await fresh();
    await db.exec(UP);
    const before = await names(db, "table");
    await expect(db.exec(DOWN)).rejects.toThrow(/Refusing to roll back/);
    await db.exec("rollback;").catch(() => undefined);
    expect(await names(db, "table")).toEqual(before);
  });

  it("removes exactly the migration's objects and leaves protected tables intact", async () => {
    const db = await fresh();
    const protectedBefore = await names(db, "table");
    const functionsBefore = await names(db, "function");
    await db.exec(UP);
    await db.exec(`insert into public.manga_chapters (series_id, number, slug, title)
                   values ((select id from public.manga_series where slug = 'euphoria'), 1, 'one', 'One')`);
    for (const t of TABLES) expect(await names(db, "table")).toContain(t);

    await db.exec(`set euphoria.confirm_manga_rollback = 'yes';`);
    await db.exec(DOWN);

    expect(await names(db, "table")).toEqual(protectedBefore);
    expect(await names(db, "function")).toEqual(functionsBefore);
    const signups = await db.query<{ n: number }>("select count(*)::int as n from public.interest_signups");
    expect(signups.rows[0]?.n).toBe(1);
    const grant = await db.query<{ ok: boolean }>(
      "select has_table_privilege('anon', 'public.interest_signups', 'INSERT') as ok");
    expect(grant.rows[0]?.ok).toBe(true);
  });

  it("the migration can be re-applied after a rollback", async () => {
    const db = await fresh();
    await db.exec(UP);
    await db.exec(`set euphoria.confirm_manga_rollback = 'yes';`);
    await db.exec(DOWN);
    await db.exec(UP);
    for (const t of TABLES) expect(await names(db, "table")).toContain(t);
  });
});
