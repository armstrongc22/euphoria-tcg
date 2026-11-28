/**
 * @vitest-environment jsdom
 *
 * Reader rendering against a mocked manifest (no Worker, no Supabase):
 * locked pages never become <img>, the paywall takes the first locked page's
 * place, arrow keys follow the reading direction, the mature gate blocks pages
 * until acknowledged, and API failures get clear states.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Manifest } from "../src/platform/types";

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  apiFetch: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => null }));
vi.mock("../src/platform/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/api")>();
  return {
    ...actual,
    apiFetch: mocks.apiFetch,
    api: { ...actual.api, manifest: mocks.manifest },
  };
});

import { ApiError } from "../src/platform/api";
import { AuthProvider } from "../src/platform/auth";
import { Reader } from "../src/platform/reader/Reader";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
beforeEach(() => {
  mocks.manifest.mockReset();
  mocks.apiFetch.mockClear();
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

function makeManifest(opts: {
  pages?: number;
  open?: number;
  direction?: "rtl" | "ltr";
  viewMode?: "paged" | "vertical";
  mature?: boolean;
  entitled?: boolean;
  premiumEnabled?: boolean;
  reason?: Manifest["access"]["reason"];
  /** Signature suffix, to tell re-signed URLs apart. */
  sig?: string;
}): Manifest {
  const n = opts.pages ?? 5;
  const open = opts.open ?? 3;
  const entitled = opts.entitled ?? open >= n;
  return {
    chapter: {
      id: "11111111-1111-4111-8111-111111111111",
      slug: "the-first-light",
      number: 1,
      title: "The First Light",
      summary: null,
      synopsis: null,
      coverUrl: null,
      publishAt: "2026-11-01T00:00:00Z",
      status: "published",
      accessLevel: entitled ? "free" : "premium",
      freeFrom: null,
      mature: opts.mature ?? false,
      contentWarning: opts.mature ? "Graphic violence." : null,
      readingDirection: opts.direction ?? "rtl",
      viewMode: opts.viewMode ?? "paged",
      amazonUrl: null,
      pageCount: n,
    },
    series: { slug: "euphoria", title: "EUPHORIA" },
    access: {
      entitled,
      reason: opts.reason ?? (entitled ? "free" : "signed_out"),
      previewPages: Math.min(open, n),
      lockedPages: Math.max(0, n - open),
      premiumEnabled: opts.premiumEnabled ?? true,
    },
    pages: Array.from({ length: n }, (_, i) => {
      const locked = i >= open;
      return {
        position: i + 1,
        width: 1000,
        height: 1500,
        isSpread: false,
        alt: null,
        url: locked ? null : `https://example.test/media/s/p${i + 1}.webp?e=9999999999&s=${opts.sig ?? "sig"}`,
        locked,
      };
    }),
    prev: null,
    next: null,
    expiresAt: null,
  };
}

async function mount(path: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/manga/read/:slug" element={<Reader />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  // Manifest promise, then the account/progress effects.
  await act(async () => {
    await Promise.resolve();
  });
  return host;
}

function press(key: string): void {
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const imgAlts = (host: HTMLElement): string[] => [...host.querySelectorAll("img")].map((i) => i.alt);
const indicator = (host: HTMLElement): string => host.querySelector(".rdr-indicator")?.textContent ?? "";
const trackedEvents = (): string[] =>
  mocks.apiFetch.mock.calls
    .filter((c) => (c as unknown[])[0] === "/api/events")
    .map((c) => ((c as unknown[])[1] as { body: { event: string } }).body.event);

describe("Reader — paged, right-to-left, premium preview", () => {
  it("shows one unlocked page, moves the right way on arrow keys, and never renders locked pages", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 5, open: 3, direction: "rtl" }));
    const host = await mount("/manga/read/the-first-light");

    expect(mocks.manifest).toHaveBeenCalledWith("the-first-light", expect.objectContaining({ preview: false }));
    expect(imgAlts(host)).toEqual(["Page 1"]);
    expect(indicator(host)).toBe("Page 1 of 5");

    // RTL: ArrowLeft is NEXT.
    press("ArrowLeft");
    expect(imgAlts(host)).toEqual(["Page 2"]);
    // …and ArrowRight goes back.
    press("ArrowRight");
    expect(imgAlts(host)).toEqual(["Page 1"]);

    press("ArrowLeft");
    press("ArrowLeft");
    expect(imgAlts(host)).toEqual(["Page 3"]);

    // The next step is the first locked page: the paywall replaces it.
    press("ArrowLeft");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    const paywall = host.querySelector(".rdr-paywall");
    expect(paywall).not.toBeNull();
    expect(paywall!.textContent).toContain("Keep reading with");
    expect(paywall!.textContent).toContain("AI is helping us get EUPHORIA off the ground");
    const subscribe = [...paywall!.querySelectorAll("a")].find((a) => a.textContent === "Subscribe");
    expect(subscribe?.getAttribute("href")).toBe("/account/signup?next=/premium");
    expect(indicator(host)).toBe("Preview ended · 3 of 5 pages");

    // Nothing past the paywall, and no locked page URL anywhere in the DOM.
    press("ArrowLeft");
    expect(host.querySelector(".rdr-paywall")).not.toBeNull();
    expect(host.innerHTML).not.toContain("p4.webp");
    expect(host.innerHTML).not.toContain("p5.webp");

    expect(trackedEvents()).toEqual(["chapter_open", "paywall_view"]);
  });

  it("starts at ?page= and clamps past-the-preview requests to the paywall", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 5, open: 3 }));
    const host = await mount("/manga/read/the-first-light?page=5");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.querySelector(".rdr-paywall")).not.toBeNull();
  });

  it("shows 'Subscriptions open soon' and the Founder List when premium is not enabled", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 4, open: 0, premiumEnabled: false }));
    const host = await mount("/manga/read/the-first-light");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    const paywall = host.querySelector(".rdr-paywall")!;
    expect(paywall.textContent).toContain("Subscriptions open soon");
    const founder = [...paywall.querySelectorAll("a")].find((a) => a.textContent === "Join the Founder List");
    expect(founder?.getAttribute("href")).toBe("/manga#kickstarter");
  });
});

describe("Reader — directions and modes", () => {
  it("left-to-right: ArrowRight is next", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 3, open: 3, direction: "ltr" }));
    const host = await mount("/manga/read/the-first-light");
    press("ArrowRight");
    expect(imgAlts(host)).toEqual(["Page 2"]);
    press("ArrowLeft");
    expect(imgAlts(host)).toEqual(["Page 1"]);
  });

  it("vertical mode renders every unlocked page (lazily) and the paywall, never locked pages", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 6, open: 2, viewMode: "vertical" }));
    const host = await mount("/manga/read/the-first-light");
    const imgs = [...host.querySelectorAll("img")];
    expect(imgs.map((i) => i.alt)).toEqual(["Page 1", "Page 2"]);
    expect(imgs.every((i) => (i.getAttribute("src") ?? "").startsWith("https://"))).toBe(true);
    expect(host.querySelector(".rdr-paywall")).not.toBeNull();
  });

  it("reaches the chapter end when entitled and tracks completion once", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 3, open: 3, direction: "ltr" }));
    const host = await mount("/manga/read/the-first-light");
    press("End");
    expect(imgAlts(host)).toEqual(["Page 3"]);
    press("ArrowRight");
    const end = host.querySelector(".rdr-end")!;
    expect(end).not.toBeNull();
    const links = [...end.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toContainEqual(["Back to all chapters", "/manga/chapters"]);
    expect(links).toContainEqual(["Shop", "/shop"]);
    expect(links).toContainEqual(["Join the Founder List", "/manga#kickstarter"]);
    // A free chapter read signed out is exactly where Premium should be offered.
    expect(links).toContainEqual(["Subscribe", "/account/signup?next=/premium"]);
    // No Amazon CTA without a URL.
    expect(links.some(([t]) => t?.startsWith("Buy on Amazon"))).toBe(false);
    press("ArrowLeft");
    press("ArrowRight");
    expect(trackedEvents().filter((e) => e === "chapter_complete")).toHaveLength(1);
  });

  it("shows the admin preview banner", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 2, open: 2, reason: "admin_preview" }));
    const host = await mount("/manga/read/the-first-light?preview=1");
    expect(mocks.manifest).toHaveBeenCalledWith("the-first-light", expect.objectContaining({ preview: true }));
    expect(host.textContent).toContain("Admin preview — not visible to readers");
  });
});

describe("Reader — signed URL renewal", () => {
  it("re-fetches the manifest once on an image error, then offers Reload, keeping the page", async () => {
    mocks.manifest
      .mockResolvedValueOnce(makeManifest({ pages: 3, open: 3, sig: "v1" }))
      .mockResolvedValueOnce(makeManifest({ pages: 3, open: 3, sig: "v2" }))
      .mockResolvedValueOnce(makeManifest({ pages: 3, open: 3, sig: "v3" }));
    const host = await mount("/manga/read/the-first-light");
    press("ArrowLeft");
    const first = host.querySelector("img")!;
    expect(first.alt).toBe("Page 2");
    expect(first.getAttribute("src")).toContain("s=v1");

    // Expired/broken URL: one automatic re-sign via a manifest re-fetch.
    await act(async () => {
      first.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.manifest).toHaveBeenCalledTimes(2);
    const second = host.querySelector("img")!;
    expect(second.alt).toBe("Page 2");
    expect(second.getAttribute("src")).toContain("s=v2");

    // Fails again: no endless loop, a Reload control instead.
    act(() => {
      second.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")).toBeNull();
    expect(mocks.manifest).toHaveBeenCalledTimes(2);
    const reload = [...host.querySelectorAll("button")].find((b) => b.textContent === "Reload");
    expect(reload).toBeDefined();
    await act(async () => {
      reload!.click();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.manifest).toHaveBeenCalledTimes(3);
    expect(host.querySelector("img")?.getAttribute("src")).toContain("s=v3");
    expect(indicator(host)).toBe("Page 2 of 3");
  });
});

describe("Reader — mature gate and errors", () => {
  it("blocks pages behind the content warning until Continue", async () => {
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 3, open: 3, mature: true }));
    const host = await mount("/manga/read/the-first-light");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.textContent).toContain("Graphic violence.");
    const back = [...host.querySelectorAll("a")].find((a) => a.textContent === "Back to chapter");
    expect(back?.getAttribute("href")).toBe("/manga/chapter/the-first-light");
    const cont = [...host.querySelectorAll("button")].find((b) => b.textContent === "Continue")!;
    act(() => cont.click());
    expect(imgAlts(host)).toEqual(["Page 1"]);
    expect(window.localStorage.getItem("eu.reader.matureAck")).not.toBeNull();
  });

  it("remembers an anonymous acknowledgement", async () => {
    window.localStorage.setItem("eu.reader.matureAck", "2026-11-01T00:00:00.000Z");
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 3, open: 3, mature: true }));
    const host = await mount("/manga/read/the-first-light");
    expect(imgAlts(host)).toEqual(["Page 1"]);
  });

  it("explains a 404 (not found / not released)", async () => {
    mocks.manifest.mockRejectedValue(new ApiError(404, "not_found", "not_found"));
    const host = await mount("/manga/read/nope");
    expect(host.textContent).toContain("Chapter not found");
    expect(host.querySelector('a[href="/manga/chapters"]')).not.toBeNull();
  });

  it("explains a 503 (platform unavailable) and retries", async () => {
    mocks.manifest.mockRejectedValueOnce(new ApiError(503, "platform_unavailable", "x"));
    const host = await mount("/manga/read/the-first-light");
    expect(host.textContent).toContain("The reader is unavailable");
    mocks.manifest.mockResolvedValue(makeManifest({ pages: 2, open: 2 }));
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(imgAlts(host)).toEqual(["Page 1"]);
  });
});
