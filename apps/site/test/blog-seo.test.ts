/**
 * The blog's metadata from a given post list (seo/meta.ts), and the
 * prerender's blog step (src/blog/blogBuild.ts): with the platform off nothing
 * changes; with it on the published posts are read once, and when that read
 * fails the build still describes /blog but writes no post pages, rather than
 * shipping stale ones.
 */
import { describe, expect, it, vi } from "vitest";
import { loadBlogForBuild } from "../src/blog/blogBuild";
import { BLOG_POSTS, type BlogPost } from "../src/blog/posts";
import { blogIndexMeta, metaFor, NOT_FOUND_META, publicPaths } from "../src/seo/meta";
import { sitemapXml } from "../src/seo/sitemap";

const STATIC_PATHS = ["/", "/manga", "/shop", "/blog", "/play", "/cards", "/atlas", "/atlas/vintage"];

const NEW_POST: BlogPost = {
  id: "id-the-sonics",
  slug: "the-sonics",
  number: 8,
  title: "The Sonics",
  eyebrow: "Faction File · Sonic",
  tone: "blue",
  summary: "The fastest nation on the continent, and the most restless: a faction file on the Sonics and their creed.",
  sourceDoc: "",
  kind: "article",
  blocks: [{ kind: "p", text: "They run." }],
  coverAssetId: null,
  publishedAt: "2026-12-04T09:00:00.000Z",
};

const blogPostings = (meta: ReturnType<typeof metaFor>) => {
  const graph = (meta?.jsonLd[0] as { "@graph": Array<Record<string, unknown>> })["@graph"];
  return graph.find((n) => n["@type"] === "Blog")?.["blogPost"] as Array<{ url: string }> | undefined;
};

describe("blog metadata from a post list", () => {
  it("is unchanged with the platform off: posts.ts, in docket order", () => {
    expect(publicPaths()).toEqual([...STATIC_PATHS, ...BLOG_POSTS.map((p) => `/blog/${p.slug}`)]);
    expect(metaFor("/blog")).toEqual(metaFor("/blog", BLOG_POSTS));
    expect(blogPostings(metaFor("/blog"))?.length).toBe(BLOG_POSTS.filter((p) => p.kind === "article").length);
  });

  it("describes the posts it is given, and only those", () => {
    const list = [...BLOG_POSTS, NEW_POST];
    expect(publicPaths(list)).toContain("/blog/the-sonics");
    const meta = metaFor("/blog/the-sonics", list);
    expect(meta?.title).toBe("The Sonics · Euphoria Universe");
    expect(meta?.description).toBe(NEW_POST.summary);
    expect(meta?.canonical).toBe("https://euphoriauniverse.com/blog/the-sonics");
    expect(JSON.stringify(meta?.jsonLd)).toContain('"datePublished":"2026-12-04T09:00:00.000Z"');
    expect(blogPostings(metaFor("/blog", list))?.map((p) => p.url)).toContain("https://euphoriauniverse.com/blog/the-sonics");
    // A post that isn't in the list is not a page.
    expect(metaFor("/blog/the-sonics", BLOG_POSTS)).toBe(NOT_FOUND_META);
    // posts.ts posts carry no date, so their JSON-LD is as before.
    expect(JSON.stringify(metaFor("/blog/dwarves", list)?.jsonLd)).not.toContain("datePublished");
  });

  it("without a list: /blog is described without entries, post pages are left to the app", () => {
    expect(publicPaths(null)).toEqual(STATIC_PATHS);
    expect(blogPostings(blogIndexMeta(null))).toBeUndefined();
    expect(metaFor("/blog", null)?.title).toBe(metaFor("/blog")?.title);
    expect(metaFor("/blog/dwarves", null)).toBeNull();
    expect(sitemapXml(publicPaths(null))).not.toContain("/blog/");
  });
});

describe("the prerender's blog step", () => {
  const config = { url: "https://example.supabase.co", anonKey: "sb_publishable_test" };

  it("uses posts.ts and reads nothing with the platform off", async () => {
    const fetchPosts = vi.fn();
    expect(await loadBlogForBuild({ enabled: false, config, fetchPosts })).toEqual({ posts: BLOG_POSTS, problem: null });
    expect(fetchPosts).not.toHaveBeenCalled();
  });

  it("reads the published posts once with the platform on", async () => {
    const fetchPosts = vi.fn(async () => [NEW_POST]);
    const blog = await loadBlogForBuild({ enabled: true, config, fetchPosts });
    expect(blog).toEqual({ posts: [NEW_POST], problem: null });
    expect(fetchPosts).toHaveBeenCalledTimes(1);
    expect(fetchPosts).toHaveBeenCalledWith(config, expect.any(AbortSignal));
  });

  it("carries on without posts when the read fails or isn't configured", async () => {
    const failed = await loadBlogForBuild({
      enabled: true,
      config,
      fetchPosts: async () => {
        throw new Error("fetch failed");
      },
    });
    expect(failed.posts).toBeNull();
    expect(failed.problem).toMatch(/fetch failed/);

    const timedOut = await loadBlogForBuild({
      enabled: true,
      config,
      timeoutMs: 5,
      fetchPosts: (_c, signal) =>
        new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    expect(timedOut.posts).toBeNull();

    const unconfigured = await loadBlogForBuild({ enabled: true, config: null, fetchPosts: vi.fn() });
    expect(unconfigured.posts).toBeNull();
    expect(unconfigured.problem).toMatch(/VITE_SUPABASE_URL/);

    // What scripts/prerender.ts then writes: every static page, /blog included, and no post pages;
    // each path still has its metadata (the script stops on a path without any).
    const paths = publicPaths(failed.posts);
    expect(paths).toContain("/blog");
    expect(paths.some((p) => p.startsWith("/blog/"))).toBe(false);
    for (const p of paths) expect(metaFor(p, failed.posts), p).not.toBeNull();
  });
});
