/**
 * The blog editor's pure logic (src/platform/admin/blogEditorLogic.ts): block
 * operations, slug and number defaults, and validation. Every one of the seven
 * seeded posts must load into the form and save back identically, so moving
 * them into the editor loses nothing.
 */
import { describe, expect, it } from "vitest";
import { findCardByName } from "../src/blog/featured";
import { postToContent } from "../src/blog/blogLogic";
import { BLOG_POSTS } from "../src/blog/posts";
import {
  addBlock,
  blogConflictMessage,
  droppedAssets,
  emptyBlogForm,
  formToPost,
  headingsOf,
  moveBlock,
  newFeatured,
  newLink,
  nextFreeNumber,
  removeBlock,
  rowToForm,
  sameForm,
  suggestBlogSlug,
  updateBlock,
  validateBlogForm,
  type BlogForm,
  type BlogValidationContext,
} from "../src/platform/admin/blogEditorLogic";
import { rowFor } from "./fixtures/blogRows";

const isCard = (name: string) => findCardByName(name) !== undefined;
const draft: BlogValidationContext = { intent: "draft", isCard };
const publish: BlogValidationContext = { intent: "publish", isCard };

function filled(over: Partial<BlogForm> = {}): BlogForm {
  const f = emptyBlogForm(8);
  return {
    ...f,
    title: "The Sonics",
    slug: "the-sonics",
    summary: "Speed as a creed.",
    blocks: [{ key: "b-a", kind: "p", text: "They run." }],
    ...over,
  };
}

function errorsOf(form: BlogForm, ctx: BlogValidationContext) {
  const v = validateBlogForm(form, ctx);
  if (v.ok) throw new Error("expected errors");
  return v.errors;
}

describe("body blocks", () => {
  it("adds, reorders, edits and deletes blocks without touching the others", () => {
    let blocks = emptyBlogForm(1).blocks;
    expect(blocks.map((b) => b.kind)).toEqual(["p"]);
    blocks = addBlock(blocks, "h2");
    blocks = addBlock(blocks, "img");
    blocks = addBlock(blocks, "pull", 0);
    expect(blocks.map((b) => b.kind)).toEqual(["pull", "p", "h2", "img"]);
    const keys = blocks.map((b) => b.key);
    expect(new Set(keys).size).toBe(4);

    blocks = moveBlock(blocks, 2, -1);
    expect(blocks.map((b) => b.kind)).toEqual(["pull", "h2", "p", "img"]);
    expect(moveBlock(blocks, 0, -1).map((b) => b.kind)).toEqual(["pull", "h2", "p", "img"]);
    expect(moveBlock(blocks, 3, 1).map((b) => b.kind)).toEqual(["pull", "h2", "p", "img"]);

    blocks = updateBlock(blocks, 1, { text: "The Run" });
    expect(blocks[1]).toMatchObject({ kind: "h2", text: "The Run" });
    blocks = updateBlock(blocks, 3, { asset: "a1", alt: "A track" });
    expect(blocks[3]).toMatchObject({ kind: "img", asset: "a1", alt: "A track", caption: "" });

    blocks = removeBlock(blocks, 0);
    expect(blocks.map((b) => b.kind)).toEqual(["h2", "p", "img"]);
    expect(blocks.map((b) => b.key)).toEqual([keys[2], keys[1], keys[3]]);
  });

  it("lists each heading once, in order, as the featured cards' anchors", () => {
    const blocks = [
      { key: "1", kind: "h2" as const, text: " One " },
      { key: "2", kind: "p" as const, text: "x" },
      { key: "3", kind: "h2" as const, text: "Two" },
      { key: "4", kind: "h2" as const, text: "One" },
      { key: "5", kind: "h2" as const, text: "" },
    ];
    expect(headingsOf(blocks)).toEqual(["One", "Two"]);
  });
});

describe("defaults", () => {
  it("numbers a new post after the highest entry and slugs it from the title", () => {
    expect(nextFreeNumber([1, 2, 7, 3])).toBe(8);
    expect(nextFreeNumber([])).toBe(1);
    expect(emptyBlogForm(8).number).toBe("8");
    expect(suggestBlogSlug("The Sonics: Speed & Creed!")).toBe("the-sonics-speed-creed");
    expect(suggestBlogSlug("x".repeat(200)).length).toBeLessThanOrEqual(80);
  });

  it("treats forms that differ only in editor keys as unchanged", () => {
    const a = filled();
    const b = { ...a, blocks: a.blocks.map((x) => ({ ...x, key: "other" })) };
    expect(sameForm(a, b)).toBe(true);
    expect(sameForm(a, { ...a, title: "Changed" })).toBe(false);
  });
});

describe("validateBlogForm", () => {
  it("saves a draft with only a title, slug and number; empty text blocks are dropped", () => {
    const v = validateBlogForm(filled({ summary: "", blocks: [{ key: "e", kind: "p", text: "  " }] }), draft);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.payload.blocks).toEqual([]);
  });

  it("requires a summary and a paragraph to publish", () => {
    const e = errorsOf(filled({ summary: "", blocks: [] }), publish);
    expect(e.summary).toMatch(/summary/);
    expect(e.body).toMatch(/paragraph/);
  });

  it("checks the title, the slug's form and the number", () => {
    const e = errorsOf(filled({ title: "", slug: "Bad Slug", number: "0" }), draft);
    expect(e.title).toBeDefined();
    expect(e.slug).toMatch(/lowercase/);
    expect(e.number).toMatch(/whole number/);
    expect(errorsOf(filled({ number: "2.5" }), draft).number).toBeDefined();
    expect(errorsOf(filled({ slug: "a".repeat(81) }), draft).slug).toMatch(/Too long/);
  });

  it("refuses another post's slug or number", () => {
    const e = errorsOf(filled({ slug: "dwarves", number: "3" }), {
      ...draft,
      takenSlugs: new Set(["dwarves"]),
      takenNumbers: new Set([3]),
    });
    expect(e.slug).toMatch(/already/);
    expect(e.number).toMatch(/already/);
  });

  it("counts summary characters as Postgres does and caps it at 400", () => {
    expect(validateBlogForm(filled({ summary: "é".repeat(400) }), draft).ok).toBe(true);
    expect(errorsOf(filled({ summary: "x".repeat(401) }), draft).summary).toMatch(/401/);
  });

  it("needs an uploaded image and alt text for every image block; the caption is optional", () => {
    const form = filled({
      blocks: [
        { key: "p", kind: "p", text: "Lead." },
        { key: "i1", kind: "img", asset: null, alt: "", caption: "" },
        { key: "i2", kind: "img", asset: "a2", alt: "", caption: "" },
      ],
    });
    const e = errorsOf(form, draft);
    expect(e.blocks?.["i1"]?.image).toMatch(/Upload/);
    expect(e.blocks?.["i1"]?.alt).toMatch(/Describe/);
    expect(e.blocks?.["i2"]?.image).toBeUndefined();
    expect(e.blocks?.["i2"]?.alt).toBeDefined();

    const ok = validateBlogForm(
      filled({
        blocks: [
          { key: "p", kind: "p", text: "Lead." },
          { key: "i2", kind: "img", asset: "a2", alt: " The track ", caption: "" },
          { key: "i3", kind: "img", asset: "a3", alt: "Finish", caption: "Day two" },
        ],
      }),
      publish,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.payload.blocks).toEqual([
        { kind: "p", text: "Lead." },
        { kind: "img", asset: "a2", alt: "The track" },
        { kind: "img", asset: "a3", alt: "Finish", caption: "Day two" },
      ]);
    }
  });

  it("checks featured cards against the card list, once each, anchored to a real heading", () => {
    const form = filled({
      blocks: [
        { key: "p", kind: "p", text: "Lead." },
        { key: "h", kind: "h2", text: "The Alacapati Rajahs" },
      ],
      featured: [
        { key: "f1", name: "Prosperity", anchor: "", loreException: false },
        { key: "f2", name: "Not A Real Card", anchor: "", loreException: false },
        { key: "f3", name: "Prosperity", anchor: "", loreException: false },
        { key: "f4", name: "Atlas Alacapati", anchor: "Gone Heading", loreException: false },
        { key: "f5", name: "Atlas Alacapati ", anchor: "The Alacapati Rajahs", loreException: false },
      ],
    });
    const e = errorsOf(form, draft);
    expect(e.featured?.["f1"]).toBeUndefined();
    expect(e.featured?.["f2"]?.name).toMatch(/No card/);
    expect(e.featured?.["f3"]?.name).toMatch(/already/);
    expect(e.featured?.["f4"]?.anchor).toMatch(/heading/);
    expect(e.featured?.["f5"]?.name).toMatch(/already/);
  });

  it("needs a headline for a call to action with text or links, and valid link destinations", () => {
    const link = (label: string, dest: "beta" | "path", path: string) => ({ ...newLink(), label, dest, path });
    const l1 = link("Play", "beta", "/");
    const l2 = link("", "path", "/cards");
    const l3 = link("Out", "path", "https://x.example");
    const e = errorsOf(filled({ ctaHeadline: "", ctaLinks: [l1, l2, l3] }), draft);
    expect(e.ctaHeadline).toMatch(/headline/);
    expect(e.links?.[l1.key]).toBeUndefined();
    expect(e.links?.[l2.key]?.label).toBeDefined();
    expect(e.links?.[l3.key]?.path).toMatch(/starts with \//);
    expect(errorsOf(filled({ ctaHeadline: "Go", ctaLinks: [l1, l1, l1, l1].map((l) => ({ ...l, key: Math.random().toString() })) }), draft).ctaLinks).toMatch(/3/);

    const ok = validateBlogForm(
      filled({ ctaHeadline: " Go ", ctaBody: "", ctaLinks: [{ ...l1, primary: true }, link("Cards", "path", "/cards?faction=Dwarf")] }),
      draft,
    );
    expect(ok.ok && ok.payload.cta).toEqual({
      headline: "Go",
      links: [
        { label: "Play", to: "beta", primary: true },
        { label: "Cards", to: "/cards?faction=Dwarf" },
      ],
    });
    const none = validateBlogForm(filled(), draft);
    expect(none.ok && none.payload.cta).toBeNull();
  });

  it("saves a restricted entry with no body and no cards, whatever the form still holds", () => {
    const form = filled({
      kind: "restricted",
      blocks: [{ key: "x", kind: "img", asset: null, alt: "", caption: "" }],
      featured: [{ ...newFeatured(), name: "Not A Real Card" }],
    });
    const v = validateBlogForm(form, publish);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.payload.kind).toBe("restricted");
      expect(v.payload.blocks).toEqual([]);
      expect(v.payload.featured_cards).toEqual([]);
    }
  });

  it("loads and saves every seeded post without changing it", () => {
    for (const post of BLOG_POSTS) {
      const form = rowToForm(rowFor(post));
      const v = validateBlogForm(form, publish);
      expect(v.ok, post.slug).toBe(true);
      if (v.ok) expect(v.payload, post.slug).toEqual(postToContent(post));
    }
  });
});

describe("helpers", () => {
  it("previews whatever is filled in", () => {
    const post = formToPost(emptyBlogForm(9));
    expect(post.title).toBe("Untitled");
    expect(post.number).toBe(9);
    expect(post.blocks).toEqual([]);
    const restricted = formToPost({ ...filled(), kind: "restricted" });
    expect(restricted.blocks).toBeUndefined();
  });

  it("names a taken slug or number, and leaves other errors alone", () => {
    expect(blogConflictMessage({ code: "23505", message: 'duplicate key value violates unique constraint "blog_posts_slug_key"' })).toMatch(
      /slug/,
    );
    expect(blogConflictMessage({ code: "23505", details: "Key (number)=(3) already exists." })).toMatch(/number/);
    expect(blogConflictMessage({ code: "42501", message: "slug" })).toBeNull();
    expect(blogConflictMessage(null)).toBeNull();
  });

  it("finds the images a save dropped", () => {
    expect(droppedAssets(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
  });
});
