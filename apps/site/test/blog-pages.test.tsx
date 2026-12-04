/**
 * @vitest-environment jsdom
 *
 * The public blog with the manga platform off (production today): the site's
 * own routes, no loaders, every post from posts.ts and nothing read from
 * Supabase.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter, type RouteObject } from "react-router-dom";

const supabase = vi.hoisted(() => ({ getSupabaseClient: vi.fn(() => null) }));
vi.mock("@euphoria/core/supabase-client", () => supabase);

import { routes } from "../src/routes";
import { BLOG_POSTS } from "../src/blog/posts";
import { MANGA_PLATFORM_ENABLED } from "../src/platform/flags";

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

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function findRoute(list: RouteObject[], path: string): RouteObject | undefined {
  for (const r of list) {
    if (r.path === path) return r;
    const inner = r.children ? findRoute(r.children, path) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

async function mount(path: string, ready: string): Promise<void> {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
  });
  for (let i = 0; i < 40 && document.querySelector(ready) === null; i++) {
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
}

describe("the blog with the platform off", () => {
  it("has no loaders on its routes", () => {
    expect(MANGA_PLATFORM_ENABLED).toBe(false);
    expect(findRoute(routes, "blog")?.loader).toBeUndefined();
    expect(findRoute(routes, "blog/:slug")?.loader).toBeUndefined();
  });

  it("lists the seven entries of posts.ts", async () => {
    await mount("/blog", ".bl-index");
    expect(document.querySelectorAll(".bl-index > li")).toHaveLength(BLOG_POSTS.length);
    expect(document.querySelector(".bl-lead__title")?.textContent).toBe("Port Troy");
    expect(document.querySelector(".bl-archive__head .bw-meta")?.textContent).toBe("7 entries, in the order they were filed");
    expect(supabase.getSupabaseClient).not.toHaveBeenCalled();
  });

  it("renders a post, its cards and the restricted Shaman file from posts.ts", async () => {
    await mount("/blog/dwarves", ".bl-post__title");
    expect(document.querySelector(".bl-post__title")?.textContent).toBe(BLOG_POSTS.find((p) => p.slug === "dwarves")!.title);
    expect(document.querySelectorAll(".bl-post__body > p").length).toBeGreaterThan(3);
    act(() => root?.unmount());
    document.body.innerHTML = "";

    await mount("/blog/shamans", ".bl-restricted");
    expect(document.querySelector(".bl-restricted")).not.toBeNull();
    expect(document.querySelector(".bl-post__body")).toBeNull();
    expect(supabase.getSupabaseClient).not.toHaveBeenCalled();
  });
});
