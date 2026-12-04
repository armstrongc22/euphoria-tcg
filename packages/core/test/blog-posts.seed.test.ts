// @vitest-environment node
/**
 * The blog seed (supabase/migrations/20261205120100_blog_posts_seed.sql) is
 * generated from the site's BLOG_POSTS by scripts/blog/seed-sql.ts. These tests
 * fail when the two drift apart, and prove the seed loads exactly those posts.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BLOG_POSTS } from "../../../apps/site/src/blog/posts";
import { SEED_FILE, buildSeedSql, seedPublishedAt } from "../../../scripts/blog/seed-sql";
import { MANGA, asUser, count, read, supabaseShell } from "./supabase-pglite";

const BLOG = read("supabase/migrations/20261205120000_blog_posts.sql");
const SEED = read(SEED_FILE);

describe("blog seed migration", () => {
  it("is exactly what scripts/blog/seed-sql.ts generates from posts.ts (regenerate it after editing posts.ts)", () => {
    // Git may check the file out with CRLF line endings on Windows.
    expect(SEED.replace(/\r\n/g, "\n")).toBe(buildSeedSql());
  });

  it("covers the seven launch posts, numbered 1–7", () => {
    expect(BLOG_POSTS.map((p) => p.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  describe("loaded into the database", () => {
    let db: PGlite;
    beforeAll(async () => {
      db = await supabaseShell();
      await db.exec(MANGA);
      await db.exec(BLOG);
      await db.exec(SEED);
    });

    it("holds the seven posts exactly as posts.ts has them, all published", async () => {
      const rows = await db.query(
        `select slug, number, title, eyebrow, tone, summary, kind, blocks, cta, featured_cards, source_doc, status
           from public.blog_posts order by number`);
      expect(rows.rows).toEqual(BLOG_POSTS.map((p) => ({
        slug: p.slug,
        number: p.number,
        title: p.title,
        eyebrow: p.eyebrow,
        tone: p.tone,
        summary: p.summary,
        kind: p.kind,
        blocks: p.blocks ?? [],
        cta: p.cta ?? null,
        featured_cards: p.featuredCards ?? [],
        source_doc: p.sourceDoc,
        status: "published",
      })));
    });

    it("dates each post at a fixed time, so newest-first is docket order reversed", async () => {
      const rows = (await db.query<{ number: number; published_at: Date; created_by: string | null }>(
        "select number, published_at, created_by from public.blog_posts order by published_at desc")).rows;
      expect(rows.map((r) => r.number)).toEqual([7, 6, 5, 4, 3, 2, 1]);
      for (const r of rows) {
        expect(r.published_at.toISOString()).toBe(seedPublishedAt(r.number));
        expect(r.created_by).toBeNull();
      }
    });

    it("the Shaman file stays restricted: no body, no card callouts, its muted CTA", async () => {
      const shamans = (await db.query<{ kind: string; blocks: unknown; featured_cards: unknown; cta: { headline: string } }>(
        "select kind, blocks, featured_cards, cta from public.blog_posts where slug = 'shamans'")).rows[0]!;
      expect(shamans).toMatchObject({ kind: "restricted", blocks: [], featured_cards: [] });
      expect(shamans.cta.headline).toBe("PUBLIC ARCHIVES AVAILABLE");
    });

    it("every visitor can read them", async () => {
      await db.exec("reset role;");
      await db.query("select set_config('request.jwt.claims', '', false)");
      await db.exec("set role anon;");
      expect(await count(db, "select count(*)::int as n from public.blog_posts")).toBe(7);
      await db.exec("reset role;");
    });

    it("re-running it never overwrites an administrator's edits", async () => {
      await asUser(db, null);
      await db.query("update public.blog_posts set title = 'Edited in the admin' where slug = 'port-troy'");
      await db.exec(SEED);
      expect(await count(db, "select count(*)::int as n from public.blog_posts")).toBe(7);
      const title = (await db.query<{ title: string }>("select title from public.blog_posts where slug = 'port-troy'")).rows[0]!;
      expect(title.title).toBe("Edited in the admin");
    });
  });
});
