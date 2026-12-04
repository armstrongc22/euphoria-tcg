/**
 * Blog rows ↔ BlogPost (src/blog/blogLogic.ts): the seven posts survive the
 * round trip through the table's columns unchanged, malformed JSON is dropped
 * rather than rendered, and the docket helpers order posts by entry number.
 * With the platform flag off (as in this file), the blog's data source is
 * still posts.ts.
 */
import { describe, expect, it } from "vitest";
import { BLOG_POSTS, type BlogPost } from "../src/blog/posts";
import {
  blogImageUrl,
  isCtaDestination,
  leadPost,
  neighbours,
  parseBlock,
  parseBlocks,
  parseCta,
  parseFeaturedCards,
  postAssetIds,
  rowToPost,
  rowsToPosts,
  withPost,
} from "../src/blog/blogLogic";
import { forgetBlogPosts, freshBlogPosts, knownBlogPosts } from "../src/blog/blogData";
import { rowFor } from "./fixtures/blogRows";

describe("rowToPost", () => {
  it("returns every post in posts.ts unchanged from its row", () => {
    for (const post of BLOG_POSTS) {
      const back = rowToPost(rowFor(post));
      expect(back, post.slug).toEqual({
        ...post,
        id: `id-${post.slug}`,
        coverAssetId: null,
        publishedAt: "2026-12-01T12:00:00.000Z",
      });
    }
  });

  it("keeps the restricted entry bodiless and cardless whatever the row holds", () => {
    const shamans = BLOG_POSTS.find((p) => p.slug === "shamans")!;
    const row = rowFor(shamans, {
      blocks: [{ kind: "p", text: "leaked lore" }],
      featured_cards: [{ name: "Prosperity" }],
    });
    const post = rowToPost(row)!;
    expect(post.kind).toBe("restricted");
    expect(post.blocks).toBeUndefined();
    expect(post.featuredCards).toBeUndefined();
    expect(post.cta?.headline).toBe("PUBLIC ARCHIVES AVAILABLE");
  });

  it("refuses rows it can't show", () => {
    const base = rowFor(BLOG_POSTS[0]!);
    expect(rowToPost({ ...base, slug: "Not A Slug" })).toBeNull();
    expect(rowToPost({ ...base, tone: "orange" })).toBeNull();
    expect(rowToPost({ ...base, kind: "video" })).toBeNull();
    expect(rowToPost({ ...base, title: "  " })).toBeNull();
    expect(rowToPost({ ...base, number: 0 })).toBeNull();
  });

  it("maps nulls to the page's defaults and keeps the cover", () => {
    const post = rowToPost({
      ...rowFor(BLOG_POSTS[0]!),
      eyebrow: null,
      summary: null,
      source_doc: null,
      cta: null,
      cover_asset_id: "asset-cover",
    })!;
    expect(post.eyebrow).toBe("");
    expect(post.summary).toBe("");
    expect(post.sourceDoc).toBe("");
    expect(post.cta).toBeUndefined();
    expect(post.coverAssetId).toBe("asset-cover");
  });

  it("orders rows by entry number and drops unusable ones", () => {
    const rows = [rowFor(BLOG_POSTS[2]!), rowFor(BLOG_POSTS[0]!), { ...rowFor(BLOG_POSTS[1]!), tone: "x" }];
    expect(rowsToPosts(rows).map((p) => p.number)).toEqual([1, 3]);
  });
});

describe("JSON columns", () => {
  it("parses text and image blocks, dropping malformed ones", () => {
    expect(parseBlock({ kind: "p", text: "Hi" })).toEqual({ kind: "p", text: "Hi" });
    expect(parseBlock({ kind: "h2", text: "" })).toBeNull();
    expect(parseBlock({ kind: "img", asset: "a1", alt: "A map" })).toEqual({ kind: "img", asset: "a1", alt: "A map" });
    expect(parseBlock({ kind: "img", asset: "a1", alt: "A map", caption: "The south" })).toEqual({
      kind: "img",
      asset: "a1",
      alt: "A map",
      caption: "The south",
    });
    expect(parseBlock({ kind: "img", alt: "no asset" })).toBeNull();
    expect(parseBlock({ kind: "img", asset: "a1" })).toBeNull();
    expect(parseBlock({ kind: "video", text: "x" })).toBeNull();
    expect(parseBlocks("nope")).toEqual([]);
    expect(parseBlocks([{ kind: "p", text: "a" }, null, { kind: "pull", text: "b" }])).toHaveLength(2);
  });

  it("accepts the beta and internal paths as CTA destinations, nothing else", () => {
    expect(isCtaDestination("beta")).toBe(true);
    expect(isCtaDestination("/cards?faction=Dwarf")).toBe(true);
    expect(isCtaDestination("//evil.example")).toBe(false);
    expect(isCtaDestination("https://evil.example")).toBe(false);
    expect(isCtaDestination("/has space")).toBe(false);
    const cta = parseCta({
      headline: "Go",
      links: [
        { label: "Beta", to: "beta", primary: true },
        { label: "Out", to: "https://x.example" },
        { label: "", to: "/cards" },
        { label: "Cards", to: "/cards" },
      ],
    });
    expect(cta).toEqual({
      headline: "Go",
      links: [
        { label: "Beta", to: "beta", primary: true },
        { label: "Cards", to: "/cards" },
      ],
    });
    expect(parseCta({ headline: "", links: [] })).toBeUndefined();
  });

  it("parses featured cards with optional anchors and lore exceptions", () => {
    expect(
      parseFeaturedCards([{ name: "Prosperity" }, { name: "X", anchor: "H", loreException: true }, { anchor: "no name" }]),
    ).toEqual([{ name: "Prosperity" }, { name: "X", anchor: "H", loreException: true }]);
  });
});

describe("docket helpers", () => {
  it("finds neighbours, inserts posts in order and picks the newest article to lead", () => {
    expect(neighbours(BLOG_POSTS, "shamans").prev?.slug).toBe("surfers");
    expect(neighbours(BLOG_POSTS, "shamans").next?.slug).toBe("port-troy");
    expect(neighbours(BLOG_POSTS, "nope")).toEqual({ prev: undefined, next: undefined });
    const extra: BlogPost = { ...BLOG_POSTS[0]!, slug: "interlude", number: 4 };
    expect(withPost(BLOG_POSTS, extra).map((p) => p.slug).indexOf("interlude")).toBeGreaterThan(-1);
    expect(leadPost(BLOG_POSTS)?.slug).toBe("port-troy");
    expect(leadPost(BLOG_POSTS.filter((p) => p.kind === "restricted"))).toBeUndefined();
  });

  it("lists a post's images (cover first, once each) and builds their public URL", () => {
    expect(
      postAssetIds({
        coverAssetId: "c",
        blocks: [
          { kind: "img", asset: "a", alt: "" },
          { kind: "p", text: "x" },
          { kind: "img", asset: "a", alt: "" },
        ],
      }),
    ).toEqual(["c", "a"]);
    expect(blogImageUrl("abc")).toBe("/media/p/abc");
  });
});

describe("blog data source with the platform off", () => {
  it("is posts.ts, always fresh, and never forgotten", () => {
    expect(knownBlogPosts()).toBe(BLOG_POSTS);
    expect(freshBlogPosts(0, Date.now() + 1e9)).toBe(BLOG_POSTS);
    forgetBlogPosts();
    expect(knownBlogPosts()).toBe(BLOG_POSTS);
  });
});
