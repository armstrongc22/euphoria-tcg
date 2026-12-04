/**
 * Search metadata (seo/meta.ts, seo/head.ts, seo/sitemap.ts): every public
 * page has a unique title and description and a canonical URL on the custom
 * domain; unknown paths are kept out of the index; every URL in the sitemap
 * the site shipped before this release is still a page, or moved to one with a permanent redirect.
 */
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { BLOG_POSTS } from "../src/blog/posts";
import { applyMeta, headHtml, jsonForScript } from "../src/seo/head";
import { metaFor, normalizePath, NOT_FOUND_META, publicPaths, SITE_URL } from "../src/seo/meta";
import { REDIRECTS, redirectsFile } from "../src/seo/redirects";
import { sitemapXml } from "../src/seo/sitemap";

/** The sitemap.xml that production served before this release. */
const PREVIOUSLY_INDEXED = [
  "/",
  "/play",
  "/cards",
  "/manga",
  "/shop",
  "/blog",
  "/map",
  "/blog/what-is-euphoria",
  "/blog/the-world-of-euphoria",
  "/blog/dwarves",
  "/blog/monks",
  "/blog/surfers",
  "/blog/shamans",
  "/blog/port-troy",
];

describe("route metadata", () => {
  const paths = publicPaths();
  const metas = paths.map((p) => ({ path: p, meta: metaFor(p) }));

  it("covers every page, every blog post and every previously indexed URL", () => {
    const moved = new Map(REDIRECTS);
    for (const p of PREVIOUSLY_INDEXED) expect(paths).toContain(moved.get(p) ?? p);
    for (const post of BLOG_POSTS) expect(paths).toContain(`/blog/${post.slug}`);
  });

  it("moves /map to /atlas with a permanent redirect, to a page, from an address that is no longer one", () => {
    expect(REDIRECTS).toContainEqual(["/map", "/atlas"]);
    for (const [from, to] of REDIRECTS) {
      expect(paths).toContain(to);
      expect(paths).not.toContain(from);
    }
    expect(redirectsFile()).toBe("/map /atlas 301\n");
  });

  it("gives every page metadata, indexable, with a canonical URL on the custom domain", () => {
    for (const { path, meta } of metas) {
      expect(meta, path).not.toBeNull();
      expect(meta?.noindex, path).toBe(false);
      expect(meta?.canonical, path).toBe(path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path}`);
      expect(meta?.image.url.startsWith(`${SITE_URL}/`), path).toBe(true);
    }
  });

  it("gives every page a unique title and description of a sensible length", () => {
    const titles = metas.map((m) => m.meta?.title);
    const descriptions = metas.map((m) => m.meta?.description);
    expect(new Set(titles).size).toBe(titles.length);
    expect(new Set(descriptions).size).toBe(descriptions.length);
    for (const { path, meta } of metas) {
      expect(meta?.title.length ?? 0, path).toBeLessThanOrEqual(75);
      expect(meta?.description.length ?? 0, path).toBeGreaterThanOrEqual(50);
      expect(meta?.description.length ?? 0, path).toBeLessThanOrEqual(170);
    }
  });

  it("treats a trailing slash as the same page", () => {
    expect(normalizePath("/blog/")).toBe("/blog");
    expect(metaFor("/blog/")).toEqual(metaFor("/blog"));
    expect(normalizePath("/")).toBe("/");
  });

  it("keeps unknown paths and unknown posts out of the index", () => {
    expect(metaFor("/nowhere")).toBe(NOT_FOUND_META);
    expect(metaFor("/blog/no-such-post")).toBe(NOT_FOUND_META);
    expect(NOT_FOUND_META.noindex).toBe(true);
  });

  it("describes blog posts as articles with breadcrumbs", () => {
    const post = BLOG_POSTS.find((p) => p.kind === "article");
    const meta = metaFor(`/blog/${post?.slug ?? ""}`);
    expect(meta?.type).toBe("article");
    const json = JSON.stringify(meta?.jsonLd);
    expect(json).toContain('"BlogPosting"');
    expect(json).toContain('"BreadcrumbList"');
  });
});

describe("head tags", () => {
  it("escapes text and keeps JSON-LD from closing its script", () => {
    expect(jsonForScript({ a: "</script><b>" })).not.toContain("</");
    const html = headHtml({ ...NOT_FOUND_META, title: 'A "quoted" <title>' });
    expect(html).toContain("<title>A &quot;quoted&quot; &lt;title&gt;</title>");
    expect(html).toContain('<meta name="robots" content="noindex, follow" />');
    expect(html).not.toContain('rel="canonical"');
  });

  it("updates the live document and clears tags a page no longer has", () => {
    applyMeta(document, NOT_FOUND_META);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, follow");
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    const home = metaFor("/");
    if (home === null) throw new Error("no home meta");
    applyMeta(document, home);
    expect(document.title).toBe(home.title);
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(`${SITE_URL}/`);
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(`${SITE_URL}/`);
    expect(document.getElementById("route-jsonld")?.textContent).toContain('"WebSite"');
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1);
  });
});

describe("sitemap", () => {
  it("lists absolute URLs on the custom domain", () => {
    const xml = sitemapXml(publicPaths());
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const moved = new Map(REDIRECTS);
    for (const p of PREVIOUSLY_INDEXED) expect(xml).toContain(`<loc>${SITE_URL}${moved.get(p) ?? p}</loc>`);
    for (const [from] of REDIRECTS) expect(xml).not.toContain(`<loc>${SITE_URL}${from}</loc>`);
    expect(xml).not.toContain("workers.dev");
  });
});
