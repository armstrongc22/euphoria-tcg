/**
 * @vitest-environment jsdom
 *
 * The public blog with the manga platform on: /blog and /blog/:slug read the
 * published rows of public.blog_posts through their route loaders (a fake
 * Supabase client, no network). Drafts never show, image blocks render
 * responsive and lazy with their alt text and caption, a post published after
 * the list was read still opens with its own title and description, the
 * restricted entry keeps its corrupted-archive page, and a failed read says so.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter, type RouteObject } from "react-router-dom";
import type { BlogPostRow } from "../src/blog/blogLogic";

const fake = vi.hoisted(() => {
  const state: { rows: object[]; error: { message: string } | null; queries: Array<Array<[string, unknown]>> } =
    { rows: [], error: null, queries: [] };
  type Result = { data: unknown; error: { message: string } | null };
  class Query implements PromiseLike<Result> {
    private readonly filters: Array<[string, unknown]> = [];
    constructor() {
      state.queries.push(this.filters);
    }
    select(): this {
      return this;
    }
    eq(column: string, value: unknown): this {
      this.filters.push([column, value]);
      return this;
    }
    order(): this {
      return this;
    }
    abortSignal(): this {
      return this;
    }
    private result(): Result {
      if (state.error) return { data: null, error: state.error };
      return { data: state.rows.filter((r) => this.filters.every(([k, v]) => (r as Record<string, unknown>)[k] === v)), error: null };
    }
    maybeSingle(): Promise<Result> {
      const r = this.result();
      return Promise.resolve(r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null });
    }
    then<A = Result, B = never>(
      onFulfilled?: ((v: Result) => A | PromiseLike<A>) | null,
      onRejected?: ((e: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return Promise.resolve(this.result()).then(onFulfilled, onRejected);
    }
  }
  const client = { from: () => new Query() };
  return { state, client };
});

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => fake.client }));
vi.mock("../src/platform/flags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/flags")>()),
  MANGA_PLATFORM_ENABLED: true,
}));

import { routes } from "../src/routes";
import { blogIndexLoader, blogPostLoader } from "../src/blog/blogLoaders";
import { forgetBlogPosts, knownBlogPosts, primeBlogForPrerender } from "../src/blog/blogData";
import { BLOG_POSTS } from "../src/blog/posts";
import { Blog } from "../src/pages/Blog";
import { BlogPost } from "../src/pages/BlogPost";
import { metaFor } from "../src/seo/meta";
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
  window.scrollTo = () => undefined;
});
afterAll(() => {
  globalThis.Request = NodeRequest;
});

const byId = (slug: string) => BLOG_POSTS.find((p) => p.slug === slug)!;

const SONICS: BlogPostRow = {
  ...rowFor(byId("dwarves"), { id: "id-the-sonics" }),
  slug: "the-sonics",
  number: 8,
  title: "The Sonics",
  eyebrow: "Faction File · Sonic",
  tone: "blue",
  summary: "The fastest nation on the continent, and the most restless.",
  featured_cards: [],
  blocks: [
    { kind: "p", text: "They run." },
    { kind: "img", asset: "11111111-1111-4111-8111-111111111111", alt: "The Sonic track at dawn", caption: "Day two of the run" },
    { kind: "img", asset: "22222222-2222-4222-8222-222222222222", alt: "A finish line" },
  ],
  published_at: "2026-12-04T09:00:00.000Z",
};
const DRAFT: BlogPostRow = { ...rowFor(byId("surfers"), { id: "id-draft" }), slug: "secret-draft", number: 9, title: "Secret draft", status: "draft" };

let root: Root | null = null;
beforeEach(() => {
  fake.state.rows = [rowFor(byId("dwarves")), rowFor(byId("shamans")), SONICS, DRAFT];
  fake.state.error = null;
  fake.state.queries.length = 0;
  forgetBlogPosts();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const TEST_ROUTES: RouteObject[] = [
  { path: "/blog", loader: blogIndexLoader, Component: Blog },
  { path: "/blog/:slug", loader: blogPostLoader, Component: BlogPost },
];

async function mount(path: string, ready: string) {
  const router = createMemoryRouter(TEST_ROUTES, { initialEntries: [path] });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
  });
  await settle(ready);
  return router;
}

async function settle(ready: string) {
  for (let i = 0; i < 40 && document.querySelector(ready) === null; i++) {
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
}

function findRoute(list: RouteObject[], path: string): RouteObject | undefined {
  for (const r of list) {
    if (r.path === path) return r;
    const inner = r.children ? findRoute(r.children, path) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

describe("the blog with the platform on", () => {
  it("attaches the loaders to the site's blog routes", () => {
    expect(typeof findRoute(routes, "blog")?.loader).toBe("function");
    expect(typeof findRoute(routes, "blog/:slug")?.loader).toBe("function");
  });

  it("lists the published posts only, newest article leading", async () => {
    await mount("/blog", ".bl-index");
    const titles = [...document.querySelectorAll(".bl-row__title")].map((h) => h.textContent);
    expect(titles).toHaveLength(3);
    expect(titles.join(" ")).not.toContain("Secret draft");
    expect(document.querySelector(".bl-lead__title")?.textContent).toBe("The Sonics");
    expect(fake.state.queries[0]).toContainEqual(["status", "published"]);
  });

  it("renders image blocks responsive and lazy, with alt text and an optional caption", async () => {
    await mount("/blog/the-sonics", ".bl-post__title");
    const figures = document.querySelectorAll(".bl-post__body figure.bl-figure");
    expect(figures).toHaveLength(2);
    const img = figures[0]!.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/media/p/11111111-1111-4111-8111-111111111111");
    expect(img.getAttribute("alt")).toBe("The Sonic track at dawn");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(figures[0]!.querySelector("figcaption")?.textContent).toBe("Day two of the run");
    expect(figures[1]!.querySelector("figcaption")).toBeNull();
    // The metadata describes the post, though no build ever saw it.
    expect(metaFor("/blog/the-sonics")?.title).toBe("The Sonics · Euphoria Universe");
    expect(metaFor("/blog/the-sonics")?.description).toBe(SONICS.summary);
    expect(document.title).toBe("The Sonics · Euphoria Universe");
  });

  it("never shows a draft at its address", async () => {
    await mount("/blog/secret-draft", ".bl-missing h1");
    expect(document.querySelector(".bl-missing h1")?.textContent).toBe("Post not found");
  });

  it("opens a post published after the list was read", async () => {
    const router = await mount("/blog", ".bl-index");
    fake.state.rows.push({ ...SONICS, id: "id-late", slug: "late-entry", number: 10, title: "A Late Entry" });
    await act(async () => {
      await router.navigate("/blog/late-entry");
    });
    await settle(".bl-post__title");
    expect(document.querySelector(".bl-post__title")?.textContent).toBe("A Late Entry");
    expect(knownBlogPosts()?.some((p) => p.slug === "late-entry")).toBe(true);
    expect(metaFor("/blog/late-entry")?.title).toBe("A Late Entry · Euphoria Universe");
  });

  it("keeps the restricted entry's corrupted archive, with no body", async () => {
    await mount("/blog/shamans", ".bl-restricted");
    expect(document.querySelector(".bl-restricted")).not.toBeNull();
    expect(document.querySelector(".bl-post__body")).toBeNull();
  });

  it("says so when the archive can't be read, and offers to try again", async () => {
    fake.state.error = { message: "network down" };
    await mount("/blog", ".bl-unreachable");
    expect(document.querySelector(".bl-unreachable")?.textContent).toContain("couldn't be reached");
    expect(document.querySelector(".bl-unreachable button")?.textContent).toBe("Try again");
    fake.state.error = null;
    await act(async () => {
      document.querySelector<HTMLButtonElement>(".bl-unreachable button")!.click();
    });
    await settle(".bl-index");
    expect(document.querySelectorAll(".bl-index > li")).toHaveLength(3);
  });

  // Last: priming switches the module into prerender mode for the rest of this file.
  it("prerenders /blog as still opening when the build couldn't read the posts, without fetching", async () => {
    primeBlogForPrerender(null);
    fake.state.queries.length = 0;
    await mount("/blog", ".bl-archive--status");
    expect(document.querySelector(".bl-archive--status [role=status]")?.textContent).toBe("Opening the archive…");
    expect(fake.state.queries).toHaveLength(0);
    expect(metaFor("/blog/the-sonics")).toBeNull();
  });
});
