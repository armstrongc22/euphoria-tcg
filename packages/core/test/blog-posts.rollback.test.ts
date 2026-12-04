// @vitest-environment node
/**
 * Proves the manual blog rollback (supabase/rollback/20261205120000_blog_posts_down.sql)
 * is safe: it refuses to run without an explicit confirmation; after migrate →
 * seed → use → rollback the database's schema is exactly what the manga
 * platform left (tables, functions and their bodies, constraints, policies,
 * triggers, indexes, grants), no blog data or blog images remain, manga data is
 * untouched, and the migrations can be applied again.
 */
import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { MANGA, asUser, count, read, supabaseShell } from "./supabase-pglite";

const BLOG = read("supabase/migrations/20261205120000_blog_posts.sql");
const SEED = read("supabase/migrations/20261205120100_blog_posts_seed.sql");
const DOWN = read("supabase/rollback/20261205120000_blog_posts_down.sql");

const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

async function mangaPlatform(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.com');
    -- Stand-ins for tables neither migration may touch.
    create table public.profiles (id uuid primary key, email text);
    create table public.interest_signups (id uuid primary key default gen_random_uuid(), email text not null);
    grant select, insert on public.interest_signups to anon;
    insert into public.interest_signups (email) values ('fan@example.com');
  `);
  await db.exec(MANGA);
  await db.exec(`insert into public.app_admins (user_id) values ('${ADMIN}');`);
  return db;
}

/** Everything in the public schema a migration could create, change or drop. */
async function schema(db: PGlite) {
  const q = async (sql: string) => (await db.query(sql)).rows;
  return {
    tables: await q(`select table_name from information_schema.tables where table_schema = 'public' order by 1`),
    columns: await q(`select table_name, column_name, data_type, column_default, is_nullable
                        from information_schema.columns where table_schema = 'public' order by 1, 2`),
    functions: await q(`select p.proname, pg_get_function_identity_arguments(p.oid) as args,
                               replace(p.prosrc, chr(13), '') as src, p.prosecdef, p.provolatile,
                               p.proconfig::text as config, p.proacl::text as acl
                          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                         where n.nspname = 'public' order by 1, 2`),
    constraints: await q(`select conrelid::regclass::text as rel, conname, pg_get_constraintdef(oid) as def
                            from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`),
    policies: await q(`select tablename, policyname, cmd, roles::text as roles, qual, with_check
                         from pg_policies where schemaname = 'public' order by 1, 2`),
    triggers: await q(`select tgrelid::regclass::text as rel, tgname, tgenabled from pg_trigger
                        where not tgisinternal order by 1, 2`),
    indexes: await q(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 1, 2`),
    grants: await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants
                      where table_schema = 'public' order by 1, 2, 3`),
  };
}

async function newAsset(db: PGlite, kind: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `insert into public.media_assets (kind, r2_key, content_type, bytes)
     values ($1, $1 || '/' || gen_random_uuid() || '.webp', 'image/webp', 100) returning id`, [kind]);
  return r.rows[0]!.id;
}

const publicAsset = async (db: PGlite, id: string) =>
  (await db.query<{ v: unknown }>("select public.media_public_asset($1) as v", [id])).rows[0]!.v;

describe("blog rollback script", () => {
  it("refuses to run without the explicit confirmation and changes nothing", async () => {
    const db = await mangaPlatform();
    await db.exec(BLOG);
    await db.exec(SEED);
    const before = await schema(db);
    await expect(db.exec(DOWN)).rejects.toThrow(/Refusing to roll back the blog/);
    await db.exec("rollback;").catch(() => undefined);
    expect(await schema(db)).toEqual(before);
    expect(await count(db, "select count(*)::int as n from public.blog_posts")).toBe(7);
  });

  it("migrate → seed → use → rollback leaves the manga platform exactly as it was, and its data", async () => {
    const db = await mangaPlatform();
    // Manga data that must survive: a released chapter whose cover is public, and roadmap art.
    const chapterCover = await newAsset(db, "cover");
    const roadmapArt = await newAsset(db, "artwork");
    await db.query(`insert into public.manga_chapters (series_id, number, slug, title, status, publish_at, cover_asset_id)
                    values ((select id from public.manga_series where slug = 'euphoria'), 1, 'one', 'One',
                            'published', '2020-01-01', $1)`, [chapterCover]);
    await db.query(`insert into public.roadmap_items (category, title, published, image_asset_id)
                    values ('manga', 'Art', true, $1)`, [roadmapArt]);
    const before = await schema(db);
    const assetsBefore = (await db.query("select * from public.media_assets order by id")).rows;

    await db.exec(BLOG);
    await db.exec(SEED);
    // Use the blog: a post with an inline image and a cover, and a blog image a chapter also uses.
    const inline = await newAsset(db, "blog");
    const blogCover = await newAsset(db, "blog");
    const shared = await newAsset(db, "blog");
    await db.query(`insert into public.blog_posts (slug, number, title, status, cover_asset_id, blocks)
                    values ('extra', 8, 'Extra', 'published', $1, $2::jsonb)`,
      [blogCover, JSON.stringify([{ kind: "img", asset: inline, alt: "" }])]);
    await db.query(`insert into public.manga_chapters (series_id, number, slug, title, status, publish_at, cover_asset_id)
                    values ((select id from public.manga_series where slug = 'euphoria'), 2, 'two', 'Two',
                            'published', '2020-02-01', $1)`, [shared]);
    expect(await publicAsset(db, inline)).not.toBeNull();

    await db.exec(`set euphoria.confirm_blog_rollback = 'yes';`);
    await db.exec(DOWN);

    // Schema: identical to before the blog migration, media_public_asset's body included.
    expect(await schema(db)).toEqual(before);

    // Blog images are gone, except the one a chapter uses, which is now artwork and still its cover.
    expect(await count(db, "select count(*)::int as n from public.media_assets where kind = 'blog'")).toBe(0);
    expect(await count(db, "select count(*)::int as n from public.media_assets where id = any($1::uuid[])",
      [[inline, blogCover]])).toBe(0);
    const kept = (await db.query<{ kind: string; cover: string | null }>(
      `select a.kind, c.cover_asset_id as cover from public.media_assets a
         join public.manga_chapters c on c.slug = 'two' where a.id = $1`, [shared])).rows[0]!;
    expect(kept).toEqual({ kind: "artwork", cover: shared });

    // Every manga asset row is as it was, and media_public_asset behaves as the manga platform's.
    const assetsAfter = (await db.query("select * from public.media_assets where id <> $1 order by id", [shared])).rows;
    expect(assetsAfter).toEqual(assetsBefore);
    expect(await publicAsset(db, chapterCover)).not.toBeNull();
    expect(await publicAsset(db, roadmapArt)).not.toBeNull();
    expect(await publicAsset(db, shared)).not.toBeNull();
    expect(await count(db, "select count(*)::int as n from public.manga_chapters")).toBe(2);
    expect(await count(db, "select count(*)::int as n from public.interest_signups")).toBe(1);
  });

  it("the migrations can be re-applied after a rollback", async () => {
    const db = await mangaPlatform();
    await db.exec(BLOG);
    await db.exec(SEED);
    await db.exec(`set euphoria.confirm_blog_rollback = 'yes';`);
    await db.exec(DOWN);
    await db.exec(BLOG);
    await db.exec(SEED);
    await asUser(db, null);
    expect(await count(db, "select count(*)::int as n from public.blog_posts where status = 'published'")).toBe(7);
  });
});
