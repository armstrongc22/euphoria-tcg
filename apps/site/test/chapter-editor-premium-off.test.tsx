/**
 * @vitest-environment jsdom
 *
 * The chapter editor while Premium (subscription checkout) is off: a new
 * chapter starts "Free for everyone", and a chapter set to Premium carries a
 * warning that readers will see only its free preview. With Premium on, a new
 * chapter keeps the fail-closed Premium default and there is no warning.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => null }));
vi.mock("../src/platform/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/settings")>()),
  loadPublicSettings: () => Promise.resolve(settings.value),
  usePublicSettings: () => ({ settings: settings.value, loaded: true }),
}));
vi.mock("../src/platform/admin/adminDb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/admin/adminDb")>();
  // Every query the editor builds resolves to an empty list.
  const query: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "maybeSingle"]) query[m] = () => query;
  return {
    ...actual,
    db: () => ({ from: () => query }),
    run: () => Promise.resolve([]),
    loadSeries: () => Promise.resolve({ id: "series-1", slug: "euphoria", title: "EUPHORIA" }),
  };
});

import { AdminChapterEditor } from "../src/platform/admin/ChapterEditor";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function openNewChapter(): Promise<HTMLDivElement> {
  host = document.createElement("div");
  document.body.append(host);
  const router = createMemoryRouter([{ path: "/admin/chapters/new", element: <AdminChapterEditor /> }], {
    initialEntries: ["/admin/chapters/new"],
  });
  root = createRoot(host);
  await act(async () => root!.render(<RouterProvider router={router} />));
  for (let i = 0; i < 20 && host.querySelector('input[name="access_level"]') === null; i++) {
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
  return host;
}

function radios(el: HTMLElement): { premium: HTMLInputElement; free: HTMLInputElement } {
  const [premium, free] = [...el.querySelectorAll<HTMLInputElement>('input[name="access_level"]')];
  return { premium: premium!, free: free! };
}

describe("chapter access while Premium is off", () => {
  it("starts a new chapter free for everyone, and warns if it is switched to Premium", async () => {
    settings.value = { premium_enabled: false };
    const el = await openNewChapter();
    const r = radios(el);
    expect(r.free.checked).toBe(true);
    expect(el.textContent).not.toContain("Premium is switched off");
    await act(async () => r.premium.click());
    expect(radios(el).premium.checked).toBe(true);
    expect(el.textContent).toContain("Premium is switched off");
  });

  it("keeps the Premium default and no warning when Premium is on", async () => {
    settings.value = { premium_enabled: true };
    const el = await openNewChapter();
    expect(radios(el).premium.checked).toBe(true);
    expect(el.textContent).not.toContain("Premium is switched off");
  });
});
