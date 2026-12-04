// @vitest-environment node
/**
 * Real-database checks of the blog migration (supabase/migrations/20261205120000_blog_posts.sql)
 * on PGlite with Supabase's roles, broad default grants and JWT-claim sessions:
 *   - it applies after the manga platform, in filename order, and re-runs safely;
 *   - the public sees published posts only; only an unlocked admin (PIN + emailed code) writes;
 *   - published posts can't be deleted, drafts can; publishing stamps published_at;
 *   - the JSON shape checks (blocks kinds, restricted posts carry no body);
 *   - media_public_asset() serves blog images of published posts and nothing else new.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { ADMIN_UNLOCK, MANGA, asUser, code, count, read, supabaseShell, tcgSchema, unlockedAs } from "./supabase-pglite";

const BLOG = read("supabase/migrations/20261205120000_blog_posts.sql");
const SEED = read("supabase/migrations/20261205120100_blog_posts_seed.sql");

const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const USER_A = "11111111-1111-1111-1111-111111111111";

const DENIED = "42501";
const CHECK = "23514";
const UNIQUE = "23505";

async function asAnon(db: PGlite): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', '', false)");
  await db.exec("set role anon;");
}

async function asService(db: PGlite): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', '', false)");
  await db.exec("set role service_role;");
}

const asAdmin = (db: PGlite) => unlockedAs(db, ADMIN);
const asOwner = (db: PGlite) => asUser(db, null);

/** The manga platform with one admin, then the blog migration. */
async function platform(): Promise<PGlite> {
  const db = await supabaseShell();
  await db.exec(`insert into auth.users (id, email) values
                   ('${ADMIN}', 'admin@example.com'), ('${USER_A}', 'a@example.com');`);
  await db.exec(MANGA);
  await db.exec(`insert into public.app_admins (user_id) values ('${ADMIN}');`);
  await db.exec(BLOG);
  await db.exec(ADMIN_UNLOCK);
  return db;
}

/** Inserts a post as the database owner (bypasses RLS); returns its id. */
async function post(db: PGlite, slug: string, number: number, over: Record<string, unknown> = {}): Promise<string> {
  await asOwner(db);
  const cols = { slug, number, title: `Post ${number}`, status: "draft", ...over };
  const keys = Object.keys(cols);
  const r = await db.query<{ id: string }>(
    `insert into public.blog_posts (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(cols),
  );
  return r.rows[0]!.id;
}

/** A media asset of the given kind, as the database owner; returns its id. */
async function asset(db: PGlite, kind: string): Promise<string> {
  await asOwner(db);
  const r = await db.query<{ id: string }>(
    `insert into public.media_assets (kind, r2_key, content_type, bytes)
     values ($1, $1 || '/' || gen_random_uuid() || '.webp', 'image/webp', 100) returning id`, [kind]);
  return r.rows[0]!.id;
}

const slugs = async (db: PGlite) =>
  (await db.query<{ slug: string }>("select slug from public.blog_posts order by number")).rows.map((r) => r.slug);

describe("blog migration — apply, rerun, scope", () => {
  it("applies after the manga platform on the production-like schema, with its seed, and re-runs safely", async () => {
    const db = await tcgSchema();
    await db.exec(MANGA);
    await db.exec(BLOG);
    await db.exec(SEED);
    await db.exec(BLOG);
    await db.exec(SEED);
    expect(await count(db, "select count(*)::int as n from public.blog_posts")).toBe(7);
    const checks = await db.query<{ def: string }>(
      `select pg_get_constraintdef(c.oid) as def from pg_constraint c
        where c.conrelid = 'public.media_assets'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%kind%'`);
    expect(checks.rows).toHaveLength(1);
    expect(checks.rows[0]!.def).toContain("'blog'");
  });

  it("never references the protected beta tables or the Founder List", () => {
    for (const name of ["profiles", "match_history", "owned_cards", "reward_events", "active_decks",
      "feedback_reports", "interest_signups"]) {
      expect(BLOG).not.toMatch(new RegExp(`public\\.${name}\\b`));
      expect(SEED).not.toMatch(new RegExp(`public\\.${name}\\b`));
    }
  });

  it("media_assets accepts kind 'blog' and still refuses unknown kinds", async () => {
    const db = await platform();
    await expect(asset(db, "blog")).resolves.toMatch(/^[0-9a-f-]{36}$/);
    expect(await code(db, `insert into public.media_assets (kind, r2_key, content_type, bytes)
                           values ('script', 'script/x', 'image/webp', 1)`)).toBe(CHECK);
  });

  it("clients get exactly read (anon) and read + write under RLS (authenticated); helpers are not callable", async () => {
    const db = await platform();
    const priv = async (role: string, p: string) => (await db.query<{ ok: boolean }>(
      `select has_table_privilege($1, 'public.blog_posts', $2) as ok`, [role, p])).rows[0]!.ok;
    expect(await priv("anon", "SELECT")).toBe(true);
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(await priv("anon", p), p).toBe(false);
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) expect(await priv("authenticated", p), p).toBe(true);
    expect(await priv("authenticated", "TRUNCATE")).toBe(false);
    const fn = async (role: string, f: string) => (await db.query<{ ok: boolean }>(
      `select has_function_privilege($1, $2, 'EXECUTE') as ok`, [role, f])).rows[0]!.ok;
    expect(await fn("authenticated", "public.blog_posts_stamp_published()")).toBe(false);
    expect(await fn("anon", "public.blog_blocks_valid(jsonb)")).toBe(false);
    expect(await fn("authenticated", "public.media_public_asset(uuid)")).toBe(false);
    expect(await fn("service_role", "public.media_public_asset(uuid)")).toBe(true);
  });
});

describe("blog posts — visibility and writes", () => {
  let db: PGlite;
  beforeEach(async () => { db = await platform(); });

  it("the public (and anyone short of an unlocked admin) sees only published posts", async () => {
    await post(db, "live", 1, { status: "published" });
    await post(db, "draft", 2);
    await asAnon(db);
    expect(await slugs(db)).toEqual(["live"]);
    await asUser(db, USER_A, "aal2");
    expect(await slugs(db)).toEqual(["live"]);
    await asUser(db, ADMIN, "aal1");
    expect(await slugs(db)).toEqual(["live"]);
    await asAdmin(db);
    expect(await slugs(db)).toEqual(["live", "draft"]);
  });

  it("anon, ordinary users and a locked admin (even at aal2) cannot insert, update or delete", async () => {
    const live = await post(db, "live", 1, { status: "published" });
    const draft = await post(db, "draft", 2);
    const insert = `insert into public.blog_posts (slug, number, title) values ('new', 9, 'New')`;

    await asAnon(db);
    expect(await code(db, insert)).toBe(DENIED);
    expect(await code(db, `update public.blog_posts set title = 'x'`)).toBe(DENIED);
    expect(await code(db, `delete from public.blog_posts`)).toBe(DENIED);

    for (const [sub, aal] of [[USER_A, "aal2"], [ADMIN, "aal1"], [ADMIN, "aal2"]] as const) {
      await asUser(db, sub, aal);
      expect(await code(db, insert), `${sub} ${aal}`).toBe(DENIED);
      // RLS hides the rows from UPDATE and DELETE: nothing changes, nothing is reported.
      await db.query(`update public.blog_posts set title = 'hacked', status = 'draft'`);
      await db.query(`delete from public.blog_posts where id = $1`, [draft]);
    }
    await asOwner(db);
    expect((await db.query(`select id, title, status from public.blog_posts order by number`)).rows).toEqual([
      { id: live, title: "Post 1", status: "published" },
      { id: draft, title: "Post 2", status: "draft" },
    ]);
  });

  it("an unlocked admin creates, edits, publishes, unpublishes and republishes a post", async () => {
    await asAdmin(db);
    const created = await db.query<{ id: string; status: string; published_at: Date | null; created_by: string; tone: string; kind: string }>(
      `insert into public.blog_posts (slug, number, title, blocks)
       values ('new-post', 8, 'New Post', '[{"kind":"p","text":"Hello"}]') returning *`);
    const row = created.rows[0]!;
    expect(row).toMatchObject({ status: "draft", published_at: null, created_by: ADMIN, tone: "gold", kind: "article" });

    await db.query(`update public.blog_posts set title = 'Edited', summary = 'Short' where id = $1`, [row.id]);
    await db.query(`update public.blog_posts set status = 'published' where id = $1`, [row.id]);
    const published = (await db.query<{ title: string; published_at: Date | null }>(
      `select title, published_at from public.blog_posts where id = $1`, [row.id])).rows[0]!;
    expect(published.title).toBe("Edited");
    expect(published.published_at).toBeInstanceOf(Date);

    await db.query(`update public.blog_posts set status = 'draft' where id = $1`, [row.id]);
    await asAnon(db);
    expect(await slugs(db)).toEqual([]);

    await asAdmin(db);
    await db.query(`update public.blog_posts set status = 'published' where id = $1`, [row.id]);
    const again = (await db.query<{ published_at: Date }>(
      `select published_at from public.blog_posts where id = $1`, [row.id])).rows[0]!;
    expect(again.published_at.getTime()).toBe(published.published_at!.getTime()); // keeps its first date
    await asAnon(db);
    expect(await slugs(db)).toEqual(["new-post"]);
  });

  it("published posts can't be deleted (unpublish first); drafts can", async () => {
    const live = await post(db, "live", 1, { status: "published" });
    const draft = await post(db, "draft", 2);
    await asAdmin(db);
    await db.query(`delete from public.blog_posts where id = $1`, [live]);
    await db.query(`delete from public.blog_posts where id = $1`, [draft]);
    expect(await slugs(db)).toEqual(["live"]);
    await db.query(`update public.blog_posts set status = 'draft' where id = $1`, [live]);
    await db.query(`delete from public.blog_posts where id = $1`, [live]);
    expect(await slugs(db)).toEqual([]);
  });

  it("publishing stamps published_at when none is given; a given date is kept", async () => {
    await asAdmin(db);
    await db.query(`insert into public.blog_posts (slug, number, title, status) values ('now', 1, 'Now', 'published')`);
    await db.query(`insert into public.blog_posts (slug, number, title, status, published_at)
                    values ('dated', 2, 'Dated', 'published', '2026-07-06T00:00:00Z')`);
    const rows = (await db.query<{ slug: string; published_at: Date }>(
      `select slug, published_at from public.blog_posts order by number`)).rows;
    expect(Date.now() - rows[0]!.published_at.getTime()).toBeLessThan(60_000);
    expect(rows[1]!.published_at.toISOString()).toBe("2026-07-06T00:00:00.000Z");
    // Clearing the date of a published post re-stamps it rather than breaking the invariant.
    await db.query(`update public.blog_posts set published_at = null where slug = 'dated'`);
    expect(await count(db, `select count(*)::int as n from public.blog_posts where published_at is null`)).toBe(0);
  });

  it("an edit touches updated_at", async () => {
    const id = await post(db, "p", 1);
    // Back-date it with triggers off (the touch trigger would overwrite the date).
    await db.exec("set session_replication_role = replica;");
    await db.query(`update public.blog_posts set updated_at = '2000-01-01' where id = $1`, [id]);
    await db.exec("set session_replication_role = origin;");
    await asAdmin(db);
    await db.query(`update public.blog_posts set title = 'Changed' where id = $1`, [id]);
    const at = (await db.query<{ updated_at: Date }>(`select updated_at from public.blog_posts where id = $1`, [id])).rows[0]!;
    expect(at.updated_at.getUTCFullYear()).toBeGreaterThan(2000);
  });

  it("checks slugs, numbers, tones, kinds, statuses and lengths", async () => {
    await post(db, "taken", 1);
    await asAdmin(db);
    const ins = (cols: string, vals: string) => code(db, `insert into public.blog_posts (${cols}) values (${vals})`);
    expect(await ins("slug, number, title", "'Bad Slug', 2, 'x'")).toBe(CHECK);
    expect(await ins("slug, number, title", `'${"a".repeat(81)}', 2, 'x'`)).toBe(CHECK);
    expect(await ins("slug, number, title", "'taken', 2, 'x'")).toBe(UNIQUE);
    expect(await ins("slug, number, title", "'other', 1, 'x'")).toBe(UNIQUE);
    expect(await ins("slug, number, title", "'other', 0, 'x'")).toBe(CHECK);
    expect(await ins("slug, number, title", "'other', 2, ''")).toBe(CHECK);
    expect(await ins("slug, number, title, tone", "'other', 2, 'x', 'pink'")).toBe(CHECK);
    expect(await ins("slug, number, title, kind", "'other', 2, 'x', 'video'")).toBe(CHECK);
    expect(await ins("slug, number, title, status", "'other', 2, 'x', 'archived'")).toBe(CHECK);
    expect(await ins("slug, number, title, summary", `'other', 2, 'x', '${"s".repeat(401)}'`)).toBe(CHECK);
    expect(await ins("slug, number, title, eyebrow", `'other', 2, 'x', '${"e".repeat(81)}'`)).toBe(CHECK);
    expect(await ins("slug, number, title, source_doc", `'other', 2, 'x', '${"d".repeat(201)}'`)).toBe(CHECK);
    expect(await ins("slug, number, title", "'other', 2, 'x'")).toBe("");
  });

  it("blocks must be an array of objects whose kind is p, h2, pull or img", async () => {
    await asAdmin(db);
    const withBlocks = (blocks: string) =>
      code(db, `insert into public.blog_posts (slug, number, title, blocks) values ('b', 1, 'B', $1::jsonb)`, [blocks]);
    expect(await withBlocks(`[{"kind":"script","text":"x"}]`)).toBe(CHECK);
    expect(await withBlocks(`[{"text":"no kind"}]`)).toBe(CHECK);
    expect(await withBlocks(`["just a string"]`)).toBe(CHECK);
    expect(await withBlocks(`[{"kind":"p","text":"ok"}, 3]`)).toBe(CHECK);
    expect(await withBlocks(`{"kind":"p","text":"not an array"}`)).toBe(CHECK);
    expect(await withBlocks(`"text"`)).toBe(CHECK);
    expect(await withBlocks(
      `[{"kind":"p","text":"a"},{"kind":"h2","text":"b"},{"kind":"pull","text":"c"},
        {"kind":"img","asset":"00000000-0000-4000-8000-000000000000","alt":"d","caption":"e"}]`)).toBe("");
  });

  it("cta must be an object when present, featured_cards an array", async () => {
    await asAdmin(db);
    const ins = (cta: string | null, cards: string) => code(db,
      `insert into public.blog_posts (slug, number, title, cta, featured_cards) values ('c', 1, 'C', $1::jsonb, $2::jsonb)`,
      [cta, cards]);
    expect(await ins(`["not", "an object"]`, "[]")).toBe(CHECK);
    expect(await ins(null, `{"name":"Prosperity"}`)).toBe(CHECK);
    expect(await ins(`{"headline":"H","links":[{"label":"Play","to":"beta","primary":true}]}`,
      `[{"name":"Prosperity"},{"name":"A Dragon’s Judgement","loreException":true}]`)).toBe("");
  });

  it("a restricted post carries no body and no card callouts", async () => {
    await asAdmin(db);
    const restricted = (blocks: string, cards: string) => code(db,
      `insert into public.blog_posts (slug, number, title, kind, blocks, featured_cards)
       values ('r', 1, 'R', 'restricted', $1::jsonb, $2::jsonb)`, [blocks, cards]);
    expect(await restricted(`[{"kind":"p","text":"lore"}]`, "[]")).toBe(CHECK);
    expect(await restricted("[]", `[{"name":"Prosperity"}]`)).toBe(CHECK);
    expect(await restricted("[]", "[]")).toBe("");
    expect(await code(db, `update public.blog_posts set blocks = '[{"kind":"p","text":"leak"}]' where slug = 'r'`)).toBe(CHECK);
  });
});

describe("blog images on the public media route (media_public_asset)", () => {
  let db: PGlite;
  beforeEach(async () => { db = await platform(); });

  const lookup = async (id: string) => {
    await asService(db);
    return (await db.query<{ v: { r2_key: string; content_type: string } | null }>(
      `select public.media_public_asset($1) as v`, [id])).rows[0]!.v;
  };
  const img = (id: string) => JSON.stringify([{ kind: "p", text: "a" }, { kind: "img", asset: id, alt: "Art" }]);

  it("serves a blog image used in a published post's blocks or as its cover", async () => {
    const inline = await asset(db, "blog");
    const cover = await asset(db, "blog");
    await post(db, "live", 1, { status: "published", blocks: img(inline), cover_asset_id: cover });
    expect(await lookup(inline)).toEqual({ r2_key: expect.stringMatching(/^blog\/[0-9a-f-]{36}\.webp$/), content_type: "image/webp" });
    expect(await lookup(cover)).not.toBeNull();
  });

  it("matches an inline image's id whatever its letter case", async () => {
    const inline = await asset(db, "blog");
    await post(db, "live", 1, { status: "published", blocks: img(inline.toUpperCase()) });
    expect(await lookup(inline)).not.toBeNull();
  });

  it("refuses a draft's images, and a post's images once it is unpublished", async () => {
    const draftImg = await asset(db, "blog");
    const draftCover = await asset(db, "blog");
    await post(db, "draft", 1, { blocks: img(draftImg), cover_asset_id: draftCover });
    expect(await lookup(draftImg)).toBeNull();
    expect(await lookup(draftCover)).toBeNull();

    const liveImg = await asset(db, "blog");
    const id = await post(db, "live", 2, { status: "published", blocks: img(liveImg) });
    expect(await lookup(liveImg)).not.toBeNull();
    await asOwner(db);
    await db.query(`update public.blog_posts set status = 'draft' where id = $1`, [id]);
    expect(await lookup(liveImg)).toBeNull();
  });

  it("refuses blog images no post uses, and non-blog assets a post points at", async () => {
    expect(await lookup(await asset(db, "blog"))).toBeNull();
    const artwork = await asset(db, "artwork");
    const page = await asset(db, "page");
    const cover = await asset(db, "cover");
    await post(db, "live", 1, {
      status: "published", cover_asset_id: cover,
      blocks: JSON.stringify([{ kind: "img", asset: artwork, alt: "" }, { kind: "img", asset: page, alt: "" }]),
    });
    expect(await lookup(artwork)).toBeNull();
    expect(await lookup(page)).toBeNull();
    expect(await lookup(cover)).toBeNull();
  });

  it("keeps the manga platform's rules: released chapter covers, volume covers, published roadmap art", async () => {
    const chapterCover = await asset(db, "cover");
    const volumeCover = await asset(db, "cover");
    const roadmapArt = await asset(db, "artwork");
    const draftCover = await asset(db, "cover");
    await asOwner(db);
    await db.query(`insert into public.manga_chapters (series_id, number, slug, title, status, publish_at, cover_asset_id)
                    values ((select id from public.manga_series where slug = 'euphoria'), 1, 'one', 'One', 'published', '2020-01-01', $1),
                           ((select id from public.manga_series where slug = 'euphoria'), 2, 'two', 'Two', 'draft', null, $2)`,
      [chapterCover, draftCover]);
    await db.query(`insert into public.manga_volumes (series_id, number, cover_asset_id)
                    values ((select id from public.manga_series where slug = 'euphoria'), 1, $1)`, [volumeCover]);
    await db.query(`insert into public.roadmap_items (category, title, published, image_asset_id)
                    values ('manga', 'Art', true, $1)`, [roadmapArt]);
    expect(await lookup(chapterCover)).not.toBeNull();
    expect(await lookup(volumeCover)).not.toBeNull();
    expect(await lookup(roadmapArt)).not.toBeNull();
    expect(await lookup(draftCover)).toBeNull();
  });

  it("is callable by the Worker (service_role) only", async () => {
    const inline = await asset(db, "blog");
    await post(db, "live", 1, { status: "published", blocks: img(inline) });
    await asAdmin(db);
    expect(await code(db, `select public.media_public_asset($1)`, [inline])).toBe(DENIED);
    await asAnon(db);
    expect(await code(db, `select public.media_public_asset($1)`, [inline])).toBe(DENIED);
  });

  it("a locked admin can't read blog images' asset rows either (media_assets stays admin-only)", async () => {
    await asset(db, "blog");
    await asUser(db, ADMIN, "aal1");
    expect(await count(db, "select count(*)::int as n from public.media_assets")).toBe(0);
    await asAdmin(db);
    expect(await count(db, "select count(*)::int as n from public.media_assets")).toBe(1);
  });
});
