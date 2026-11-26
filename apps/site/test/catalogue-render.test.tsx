/**
 * @vitest-environment jsdom
 *
 * Chapter list + chapter page against a fake Supabase client (RLS behaviour
 * simulated: an admin session sees unreleased rows, so the pages must filter).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ChapterRow, Me, UpcomingChapter } from "../src/platform/types";

interface FakeDb {
  tables: Record<string, readonly object[]>;
  rpc: Record<string, unknown[]>;
  userId: string | null;
}

const h = vi.hoisted(() => {
  const state: { db: FakeDb } = { db: { tables: {}, rpc: {}, userId: null } };

  /** Minimal PostgREST-like builder: select/eq/order/limit, thenable, maybeSingle. */
  function builder(table: string) {
    const filters: Array<[string, unknown]> = [];
    const rows = () =>
      (state.db.tables[table] ?? []).filter((r) => filters.every(([k, v]) => (r as Record<string, unknown>)[k] === v));
    const self = {
      select: () => self,
      eq: (k: string, v: unknown) => {
        filters.push([k, v]);
        return self;
      },
      order: () => self,
      limit: () => self,
      maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
      then: (ok: (v: { data: unknown; error: null }) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null }).then(ok, bad),
    };
    return self;
  }

  const client = {
    from: (t: string) => builder(t),
    rpc: (name: string) => Promise.resolve({ data: state.db.rpc[name] ?? [], error: null }),
    auth: {
      getSession: () =>
        Promise.resolve({
          data: {
            session: state.db.userId
              ? { access_token: "t", user: { id: state.db.userId } }
              : null,
          },
        }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      signOut: () => Promise.resolve({ error: null }),
    },
  };
  return { state, client, me: vi.fn(), apiFetch: vi.fn(() => Promise.resolve({})) };
});

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => h.client }));
vi.mock("../src/platform/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/api")>();
  return { ...actual, apiFetch: h.apiFetch, api: { ...actual.api, me: h.me } };
});

import { AuthProvider } from "../src/platform/auth";
import { ChapterDetail } from "../src/platform/catalogue/ChapterDetail";
import { ChapterList } from "../src/platform/catalogue/ChapterList";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

function chapter(n: number, opts: Partial<ChapterRow> = {}): ChapterRow {
  return {
    id: `ch-${n}`,
    series_id: "s",
    volume_id: null,
    arc_id: null,
    number: `${n}.00`,
    slug: `chapter-${n}`,
    title: `Title ${n}`,
    summary: `Summary ${n}`,
    synopsis: null,
    cover_asset_id: null,
    status: "published",
    publish_at: iso(-30),
    access_level: "free",
    free_from: null,
    preview_pages: 3,
    mature: false,
    content_warning: null,
    reading_direction: null,
    view_mode: null,
    amazon_url: null,
    featured: false,
    announce: true,
    page_count: 20,
    created_at: iso(-40),
    updated_at: iso(-40),
    ...opts,
  };
}

const me = (premium: boolean): Me => ({
  user: { id: "u1", email: "reader@example.test" },
  emailVerified: true,
  admin: { isAdmin: false, aal: "aal1" },
  premium: { active: premium, source: premium ? "subscription" : null, subscription: null },
  billing: { checkoutEnabled: true, livemode: false, hasCustomer: false },
});

let root: Root | null = null;
beforeEach(() => {
  h.state.db = { tables: {}, rpc: {}, userId: null };
  h.me.mockResolvedValue(me(false));
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

async function mount(path: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/manga/chapters" element={<ChapterList />} />
            <Route path="/manga/chapter/:slug" element={<ChapterDetail />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  return host;
}

describe("ChapterList", () => {
  it("lists only released chapters, grouped by volume, with progress and teasers", async () => {
    h.state.db.userId = "u1";
    h.state.db.tables = {
      manga_chapters: [
        chapter(2, { volume_id: "v1", access_level: "premium" }),
        chapter(1, { volume_id: "v1", publish_at: iso(-2) }),
        chapter(3, { publish_at: iso(5) }), // scheduled: visible to admins via RLS only
        chapter(4, { status: "draft", publish_at: null }),
        chapter(10, { volume_id: "v1", mature: true }),
      ],
      manga_volumes: [{ id: "v1", series_id: "s", number: 1, title: "Awakening", synopsis: null, cover_asset_id: null, amazon_url: null }],
      manga_arcs: [],
      manga_reading_progress: [
        { user_id: "u1", chapter_id: "ch-1", last_page: 20, max_page: 20, completed_at: iso(-1) },
        { user_id: "u1", chapter_id: "ch-2", last_page: 4, max_page: 4, completed_at: null },
      ],
    };
    const upcoming: UpcomingChapter[] = [
      { slug: "chapter-3", number: "3.00", title: "Title 3", summary: null, cover_asset_id: null, publish_at: iso(5), access_level: "premium" },
    ];
    h.state.db.rpc = { manga_upcoming_chapters: upcoming };

    const host = await mount("/manga/chapters");
    const cards = [...host.querySelectorAll<HTMLAnchorElement>(".cat-card")];
    expect(cards.map((a) => a.getAttribute("href"))).toEqual([
      "/manga/chapter/chapter-1",
      "/manga/chapter/chapter-2",
      "/manga/chapter/chapter-10",
    ]);
    expect(host.textContent).toContain("Volume 1");
    expect(host.textContent).toContain("Awakening");
    expect(cards[0]!.textContent).toContain("Completed");
    expect(cards[0]!.textContent).toContain("New");
    expect(cards[1]!.textContent).toContain("Continue p.4");
    expect(cards[1]!.textContent).toContain("Premium");
    expect(cards[2]!.textContent).toContain("Mature");
    expect(cards[2]!.textContent).toContain("Read");
    // Cover fallback tile when there is no cover.
    expect(cards[0]!.querySelector(".cat-cover--fallback")).not.toBeNull();

    const soon = host.querySelector(".cat-upcoming")!;
    expect(soon.textContent).toContain("Coming soon");
    expect(soon.textContent).toContain("Chapter 3");
    expect(soon.querySelectorAll("a")).toHaveLength(0);
  });

  it("shows a friendly empty state when nothing is released", async () => {
    h.state.db.tables = { manga_chapters: [chapter(1, { publish_at: iso(3) })], manga_volumes: [], manga_arcs: [] };
    const host = await mount("/manga/chapters");
    expect(host.querySelectorAll(".cat-card")).toHaveLength(0);
    expect(host.textContent).toContain("Chapters will appear here as they're released");
    expect(host.textContent).not.toMatch(/\b0 chapters\b/i);
    expect(host.querySelector('.cat-empty a[href="/manga"]')).not.toBeNull();
  });
});

describe("ChapterDetail", () => {
  it("offers the free preview and Premium to non-members, with the store Amazon link", async () => {
    h.state.db.userId = "u1";
    h.state.db.tables = {
      manga_chapters: [
        chapter(2, { access_level: "premium", preview_pages: 4, mature: true, content_warning: "Violence.", synopsis: "Long synopsis." }),
      ],
      manga_reading_progress: [],
      site_settings: [{ key: "amazon", value: { store_url: "https://amazon.example/store" }, is_public: true }],
    };
    const host = await mount("/manga/chapter/chapter-2");
    expect(host.querySelector("h1")?.textContent).toBe("Title 2");
    const read = [...host.querySelectorAll("a")].find((a) => a.textContent === "Read the free preview");
    expect(read?.getAttribute("href")).toBe("/manga/read/chapter-2");
    expect(host.querySelector('a[href="/premium"]')?.textContent).toBe("Get Premium");
    expect(host.textContent).toContain("4 pages");
    expect(host.textContent).toContain("Violence.");
    expect(host.textContent).toContain("Long synopsis.");
    const amazon = host.querySelector<HTMLAnchorElement>('a[href="https://amazon.example/store"]')!;
    expect(amazon.rel).toBe("noopener noreferrer");
    expect(amazon.target).toBe("_blank");
  });

  it("continues from saved progress for members", async () => {
    h.state.db.userId = "u1";
    h.me.mockResolvedValue(me(true));
    h.state.db.tables = {
      manga_chapters: [chapter(2, { access_level: "premium" })],
      manga_reading_progress: [{ user_id: "u1", chapter_id: "ch-2", last_page: 7, max_page: 9, completed_at: null }],
    };
    const host = await mount("/manga/chapter/chapter-2");
    const cont = [...host.querySelectorAll("a")].find((a) => a.textContent === "Continue from page 7");
    expect(cont?.getAttribute("href")).toBe("/manga/read/chapter-2?page=7");
    expect(host.querySelector('a[href="/premium"]')).toBeNull();
  });

  it("treats an unreleased row (admin-visible) as not found and offers a preview", async () => {
    h.state.db.tables = { manga_chapters: [chapter(5, { publish_at: iso(2) })] };
    const host = await mount("/manga/chapter/chapter-5");
    expect(host.textContent).toContain("Chapter not found");
    expect(host.querySelector('a[href="/manga/read/chapter-5?preview=1"]')).not.toBeNull();
    expect(host.querySelector('a[href="/manga/chapters"]')).not.toBeNull();
  });

  it("shows not found for an unknown slug, without a preview link", async () => {
    h.state.db.tables = { manga_chapters: [] };
    const host = await mount("/manga/chapter/missing");
    expect(host.textContent).toContain("Chapter not found");
    expect(host.querySelector('a[href*="preview=1"]')).toBeNull();
  });
});
