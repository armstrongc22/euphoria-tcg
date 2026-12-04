/**
 * @vitest-environment jsdom
 *
 * The dashboard's blog editor (/admin/blog/new, /admin/blog/:id) with its
 * database calls and image uploads mocked: the slug follows the title until
 * edited, the number defaults to the next free one, body blocks are added,
 * reordered and deleted, validation errors show inline and block the save,
 * a restricted entry hides the body and the cards, Publish/Unpublish/Delete
 * do what they say, the preview is the public article, and leaving with
 * unsaved changes asks first.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import type { BlogPostRow } from "../src/blog/blogLogic";

const db = vi.hoisted(() => ({
  listBlogPosts: vi.fn(),
  loadBlogPost: vi.fn(),
  createBlogPost: vi.fn(),
  updateBlogPost: vi.fn(),
  setBlogPostStatus: vi.fn(),
  deleteBlogDraft: vi.fn(),
}));
const assets = vi.hoisted(() => ({ deleteAssetIfUnreferenced: vi.fn(() => Promise.resolve()) }));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => null }));
vi.mock("../src/platform/admin/blogDb", () => db);
vi.mock("../src/platform/admin/adminDb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/admin/adminDb")>()),
  ...assets,
}));
vi.mock("../src/platform/admin/kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/admin/kit")>();
  return {
    ...actual,
    useAssetUrls: () => ({ urls: {}, error: null }),
    // Uploads go through the Worker; here a button stands in for the file picker.
    ImagePicker: ({ label, assetId, onChange }: { label: string; assetId: string | null; onChange: (v: string | null) => void }) => (
      <div className="test-picker" data-label={label} data-asset={assetId ?? ""}>
        <button type="button" onClick={() => onChange(`asset-${label.replace(/\W+/g, "-").toLowerCase()}`)}>
          Upload {label}
        </button>
      </div>
    ),
  };
});

import { AdminBlogEditor } from "../src/platform/admin/BlogEditor";
import { BLOG_POSTS } from "../src/blog/posts";
import { rowFor } from "./fixtures/blogRows";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const NodeRequest = globalThis.Request;
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.Request = class extends NodeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init === undefined ? init : { ...init, signal: null });
    }
  } as typeof Request;
});
afterAll(() => {
  globalThis.Request = NodeRequest;
});

const LIST = BLOG_POSTS.map((p) => ({
  id: `id-${p.slug}`,
  slug: p.slug,
  number: p.number,
  title: p.title,
  kind: p.kind,
  status: "published" as const,
  updated_at: "2026-12-01T12:00:00.000Z",
  published_at: "2026-12-01T12:00:00.000Z",
}));

let root: Root | null = null;
let router: ReturnType<typeof createMemoryRouter>;

beforeEach(() => {
  for (const f of Object.values(db)) f.mockReset();
  assets.deleteAssetIfUnreferenced.mockClear();
  db.listBlogPosts.mockResolvedValue(LIST);
  db.loadBlogPost.mockResolvedValue(null);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function tick(n = 3) {
  for (let i = 0; i < n; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
}

async function mount(path: string) {
  router = createMemoryRouter(
    [
      { path: "/admin/blog", element: <p data-testid="list">All posts</p> },
      { path: "/admin/blog/new", element: <AdminBlogEditor /> },
      { path: "/admin/blog/:id", element: <AdminBlogEditor /> },
    ],
    { initialEntries: [path] },
  );
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
  });
  await tick();
}

/** The control a visible label names (Field wires label → id). */
function control<T extends HTMLElement = HTMLInputElement>(label: string, within: ParentNode = document): T {
  const l = [...within.querySelectorAll("label")].find((x) => x.textContent?.trim() === label);
  if (!l) throw new Error(`no label "${label}"`);
  const el = l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector("input");
  if (!el) throw new Error(`no control for "${label}"`);
  return el as T;
}

async function type(el: HTMLElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

function button(text: string | RegExp): HTMLButtonElement {
  const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) =>
    typeof text === "string" ? x.textContent?.trim() === text || x.getAttribute("aria-label") === text : text.test(x.textContent ?? ""),
  );
  if (!b) throw new Error(`no button "${String(text)}"`);
  return b;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await tick();
}

const kinds = () => [...document.querySelectorAll(".adm-blog-block")].map((b) => b.getAttribute("data-kind"));
const legends = () => [...document.querySelectorAll("legend")].map((l) => l.textContent);

describe("AdminBlogEditor: a new post", () => {
  it("numbers it after the last entry and slugs it from the title until the slug is edited", async () => {
    await mount("/admin/blog/new");
    expect(control("Entry number").value).toBe("8");
    await type(control("Title"), "The Sonics: Speed & Creed");
    expect(control("Slug").value).toBe("the-sonics-speed-creed");
    await type(control("Slug"), "sonics");
    await type(control("Title"), "The Sonics");
    expect(control("Slug").value).toBe("sonics");
  });

  it("adds, reorders and deletes body blocks", async () => {
    await mount("/admin/blog/new");
    expect(kinds()).toEqual(["p"]);
    await click(button("+ Heading"));
    await click(button("+ Pull quote"));
    await click(button("+ Image"));
    expect(kinds()).toEqual(["p", "h2", "pull", "img"]);

    await click(button("Move block 2 (heading) down"));
    expect(kinds()).toEqual(["p", "pull", "h2", "img"]);
    await click(button("Move block 4 (image) up"));
    expect(kinds()).toEqual(["p", "pull", "img", "h2"]);
    expect(button("Move block 1 (paragraph) up").disabled).toBe(true);
    expect(button("Move block 4 (heading) down").disabled).toBe(true);

    await click(button("Delete block 2 (pull quote)"));
    expect(kinds()).toEqual(["p", "img", "h2"]);
  });

  it("shows validation errors inline and saves nothing until they're fixed", async () => {
    await mount("/admin/blog/new");
    await type(control("Title"), "The Sonics");
    await click(button("+ Image"));
    await click(button("Publish"));
    expect(db.createBlogPost).not.toHaveBeenCalled();
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/Fix the \d+ highlighted fields first/);
    expect(text).toMatch(/summary/i);
    expect(text).toContain("Upload an image, or delete this block.");
    expect(text).toContain("Describe the image for readers who can't see it.");
    expect(control("Summary", document).getAttribute("aria-invalid")).toBe("true");
  });

  it("saves a draft with the validated content, then opens the new post's own address", async () => {
    db.createBlogPost.mockImplementation(async (content: Record<string, unknown>, status: string) => ({
      ...rowFor(BLOG_POSTS[0]!),
      ...content,
      id: "new-id",
      status,
      published_at: null,
    }));
    db.loadBlogPost.mockImplementation(async (id: string) =>
      id === "new-id" ? { ...rowFor(BLOG_POSTS[0]!), id: "new-id", slug: "the-sonics", number: 8, title: "The Sonics", status: "draft", published_at: null } : null,
    );
    await mount("/admin/blog/new");
    await type(control("Title"), "The Sonics");
    await type(control("Paragraph text"), "They run.");
    await click(button("+ Image"));
    await click(button("Upload Picture 2"));
    await type(control("Alt text"), "The track at dawn");
    await click(button("Save draft"));

    expect(db.createBlogPost).toHaveBeenCalledTimes(1);
    const [content, status] = db.createBlogPost.mock.calls[0]!;
    expect(status).toBe("draft");
    expect(content).toMatchObject({
      slug: "the-sonics",
      number: 8,
      title: "The Sonics",
      kind: "article",
      blocks: [
        { kind: "p", text: "They run." },
        { kind: "img", asset: "asset-picture-2", alt: "The track at dawn" },
      ],
      cta: null,
      featured_cards: [],
    });
    await tick();
    expect(router.state.location.pathname).toBe("/admin/blog/new-id");
    expect(document.body.textContent).toContain("Draft created.");
  });

  it("hides the body and the featured cards for a restricted entry", async () => {
    await mount("/admin/blog/new");
    expect(legends()).toEqual(expect.arrayContaining(["Body", "Featured cards"]));
    await click(control("Restricted archive (the corrupted Shaman file)"));
    expect(legends()).not.toContain("Body");
    expect(legends()).not.toContain("Featured cards");
    expect(document.querySelector(".adm-blog-block")).toBeNull();
    expect(document.body.textContent).toContain("A restricted entry shows the corrupted-archive page");
  });

  it("checks featured cards against the card list and offers the post's headings as placements", async () => {
    await mount("/admin/blog/new");
    await type(control("Title"), "Dwarf notes");
    await click(button("+ Heading"));
    await type(control("Heading text"), "The Alacapati Rajahs");
    await click(button("+ Card"));
    await type(control("Card name"), "Not A Real Card");
    const placement = control<HTMLSelectElement>("Placement");
    expect([...placement.options].map((o) => o.textContent)).toEqual(["By the lead paragraph", "After “The Alacapati Rajahs”"]);
    await click(button("Save draft"));
    expect(db.createBlogPost).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("No card has exactly this name.");

    await type(control("Card name"), "Prosperity");
    expect(document.body.textContent).not.toContain("Pick from the suggestions.");
    await click(button("Save draft"));
    expect(db.createBlogPost).toHaveBeenCalledTimes(1);
    expect(db.createBlogPost.mock.calls[0]![0]).toMatchObject({ featured_cards: [{ name: "Prosperity" }] });
  });

  it("previews the post with the public article component", async () => {
    await mount("/admin/blog/new");
    await type(control("Title"), "The Sonics");
    await type(control("Paragraph text"), "They run.");
    await click(button("Preview"));
    expect(document.querySelector(".adm-blog-preview__frame .bl-post__title")?.textContent).toBe("The Sonics");
    expect(document.querySelector(".adm-blog-preview__frame .bl-post__body p")?.textContent).toBe("They run.");
    await click(button("Back to editing"));
    expect(control("Title").value).toBe("The Sonics");
  });

  it("asks before leaving with unsaved changes", async () => {
    await mount("/admin/blog/new");
    await type(control("Title"), "Half-written");
    const back = [...document.querySelectorAll("a")].find((a) => a.textContent === "← All posts")!;
    await click(back);
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("You have unsaved changes.");
    await click(button("Stay and keep editing"));
    expect(router.state.location.pathname).toBe("/admin/blog/new");
    expect(control("Title").value).toBe("Half-written");

    await click(back);
    await click(button("Leave without saving"));
    expect(router.state.location.pathname).toBe("/admin/blog");
  });
});

describe("AdminBlogEditor: an existing post", () => {
  const draftRow = (): BlogPostRow => ({
    ...rowFor(BLOG_POSTS.find((p) => p.slug === "dwarves")!),
    id: "id-dwarves",
    status: "draft",
    published_at: null,
  });

  it("loads the post's content into the form, slug included", async () => {
    db.loadBlogPost.mockResolvedValue(draftRow());
    await mount("/admin/blog/id-dwarves");
    expect(control("Title").value).toBe("The Dwarves");
    expect(control("Slug").value).toBe("dwarves");
    expect(control("Entry number").value).toBe("3");
    expect(document.body.textContent).toContain("Shown as Entry 03.");
    await type(control("Title"), "The Dwarves, revised");
    expect(control("Slug").value).toBe("dwarves");
  });

  it("deletes a draft only after confirming in the page", async () => {
    db.loadBlogPost.mockResolvedValue(draftRow());
    db.deleteBlogDraft.mockResolvedValue(undefined);
    await mount("/admin/blog/id-dwarves");
    await click(button("Delete draft…"));
    expect(db.deleteBlogDraft).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("This can't be undone.");
    await click(button("Keep it"));
    expect(document.body.textContent).not.toContain("This can't be undone.");
    await click(button("Delete draft…"));
    await click(button("Delete draft"));
    expect(db.deleteBlogDraft).toHaveBeenCalledWith("id-dwarves");
    expect(router.state.location.pathname).toBe("/admin/blog");
  });

  it("publishes and unpublishes; a published post can't be deleted", async () => {
    db.loadBlogPost.mockResolvedValue(draftRow());
    db.updateBlogPost.mockImplementation(async (_id: string, content: Record<string, unknown>, status?: string) => ({
      ...draftRow(),
      ...content,
      status: status ?? "draft",
      published_at: status === "published" ? "2026-12-05T10:00:00.000Z" : null,
    }));
    db.setBlogPostStatus.mockImplementation(async () => ({ ...draftRow(), status: "draft", published_at: null }));
    await mount("/admin/blog/id-dwarves");
    await click(button("Publish"));
    expect(db.updateBlogPost).toHaveBeenCalledWith("id-dwarves", expect.objectContaining({ slug: "dwarves" }), "published");
    expect(document.body.textContent).toContain("Published. It's on the blog now.");
    expect(document.querySelector("a[href='/blog/dwarves']")?.textContent).toContain("View on the blog");
    expect(() => button("Delete draft…")).toThrow();
    expect(button("Save changes")).toBeTruthy();

    await click(button("Unpublish"));
    expect(db.setBlogPostStatus).toHaveBeenCalledWith("id-dwarves", "draft");
    expect(button("Publish")).toBeTruthy();
    expect(button("Delete draft…")).toBeTruthy();
  });
});
