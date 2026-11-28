/**
 * Pure reader logic: boundaries (locked pages never become slots), navigation
 * in both reading directions, key/tap/swipe mapping, preference resolution,
 * start page, progress payloads, spreads, preload, zoom and URL refresh timing.
 */
import { describe, expect, it } from "vitest";
import {
  amazonUrlFor,
  clampIndex,
  imageErrorStep,
  indicatorText,
  isChapterComplete,
  isDoubleTap,
  isSpreadPage,
  keyToAction,
  mergeLocalProgress,
  missionText,
  navButtonAction,
  navigate,
  pageAspect,
  pageLayout,
  parseDirection,
  parsePageParam,
  parseViewMode,
  preloadUrls,
  progressPayload,
  readableBoundary,
  refreshDelayMs,
  resolvePrefs,
  savedPrefLayer,
  shouldHandleKey,
  sideToAction,
  startIndex,
  swipeAction,
  tapAction,
  tapZone,
  terminalKind,
  toggleZoom,
  zoomIn,
  zoomOut,
  type ManifestPage,
} from "../src/platform/reader/readerLogic";

function page(position: number, opts: Partial<ManifestPage> = {}): ManifestPage {
  const locked = opts.locked ?? false;
  return {
    position,
    width: 1000,
    height: 1500,
    isSpread: false,
    alt: null,
    url: locked ? null : `/media/s/p${position}.webp?e=1&s=x`,
    locked,
    ...opts,
  };
}

/** n pages, the first `open` unlocked. */
function pages(n: number, open = n): ManifestPage[] {
  return Array.from({ length: n }, (_, i) => page(i + 1, { locked: i >= open }));
}

describe("readable boundary", () => {
  it("is the index of the first locked page", () => {
    expect(readableBoundary(pages(10, 3))).toBe(3);
    expect(terminalKind(pages(10, 3))).toBe("paywall");
  });
  it("is the page count when nothing is locked", () => {
    expect(readableBoundary(pages(5))).toBe(5);
    expect(terminalKind(pages(5))).toBe("end");
  });
  it("is 0 for a zero-page preview", () => {
    expect(readableBoundary(pages(4, 0))).toBe(0);
    expect(terminalKind(pages(4, 0))).toBe("paywall");
  });
  it("treats a missing URL as locked even if the flag says otherwise", () => {
    const ps = [page(1), page(2, { url: null }), page(3)];
    expect(readableBoundary(ps)).toBe(1);
  });
  it("never lets a later unlocked page past the first locked one", () => {
    const ps = [page(1), page(2, { locked: true }), page(3)];
    expect(readableBoundary(ps)).toBe(1);
    expect(preloadUrls(ps, 0, 2)).toEqual([]);
  });
  it("handles an empty chapter", () => {
    expect(readableBoundary([])).toBe(0);
    expect(terminalKind([])).toBe("end");
  });
});

describe("navigation", () => {
  it("clamps to [0, boundary]", () => {
    expect(clampIndex(-3, 5)).toBe(0);
    expect(clampIndex(9, 5)).toBe(5);
    expect(clampIndex(2.7, 5)).toBe(2);
    expect(clampIndex(Number.NaN, 5)).toBe(0);
  });
  it("steps through pages and onto the terminal slot, but not beyond", () => {
    expect(navigate(0, "next", 3)).toBe(1);
    expect(navigate(2, "next", 3)).toBe(3); // paywall / end panel
    expect(navigate(3, "next", 3)).toBe(3);
    expect(navigate(0, "prev", 3)).toBe(0);
    expect(navigate(3, "prev", 3)).toBe(2);
  });
  it("first/last jump to the first and last READABLE page", () => {
    expect(navigate(2, "first", 5)).toBe(0);
    expect(navigate(0, "last", 5)).toBe(4);
    expect(navigate(0, "last", 0)).toBe(0);
  });
  it("maps physical sides by reading direction", () => {
    expect(sideToAction("left", "rtl")).toBe("next");
    expect(sideToAction("right", "rtl")).toBe("prev");
    expect(sideToAction("left", "ltr")).toBe("prev");
    expect(sideToAction("right", "ltr")).toBe("next");
  });
  it("places the on-screen buttons by direction in paged mode only", () => {
    expect(navButtonAction("left", "paged", "rtl")).toBe("next");
    expect(navButtonAction("right", "paged", "rtl")).toBe("prev");
    expect(navButtonAction("left", "paged", "ltr")).toBe("prev");
    expect(navButtonAction("left", "vertical", "rtl")).toBe("prev");
    expect(navButtonAction("right", "vertical", "rtl")).toBe("next");
  });
});

describe("keyboard", () => {
  const paged = (direction: "rtl" | "ltr", extra = {}) => ({ mode: "paged" as const, direction, ...extra });

  it("RTL: ArrowLeft is next, ArrowRight is previous", () => {
    expect(keyToAction("ArrowLeft", paged("rtl"))).toBe("next");
    expect(keyToAction("ArrowRight", paged("rtl"))).toBe("prev");
  });
  it("LTR: ArrowRight is next, ArrowLeft is previous", () => {
    expect(keyToAction("ArrowRight", paged("ltr"))).toBe("next");
    expect(keyToAction("ArrowLeft", paged("ltr"))).toBe("prev");
  });
  it("direction-neutral keys in paged mode", () => {
    for (const d of ["rtl", "ltr"] as const) {
      expect(keyToAction("ArrowDown", paged(d))).toBe("next");
      expect(keyToAction("PageDown", paged(d))).toBe("next");
      expect(keyToAction(" ", paged(d))).toBe("next");
      expect(keyToAction("Spacebar", paged(d))).toBe("next");
      expect(keyToAction(" ", paged(d, { shift: true }))).toBe("prev");
      expect(keyToAction("ArrowUp", paged(d))).toBe("prev");
      expect(keyToAction("PageUp", paged(d))).toBe("prev");
      expect(keyToAction("Home", paged(d))).toBe("first");
      expect(keyToAction("End", paged(d))).toBe("last");
    }
  });
  it("arrows pan while zoomed in paged mode; paging keys still turn pages", () => {
    const z = paged("rtl", { zoomed: true });
    expect(keyToAction("ArrowLeft", z)).toBe("panLeft");
    expect(keyToAction("ArrowRight", z)).toBe("panRight");
    expect(keyToAction("ArrowUp", z)).toBe("panUp");
    expect(keyToAction("ArrowDown", z)).toBe("panDown");
    expect(keyToAction("PageDown", z)).toBe("next");
    expect(keyToAction(" ", z)).toBe("next");
  });
  it("vertical mode scrolls; left/right are back/forward regardless of direction", () => {
    const v = { mode: "vertical" as const, direction: "rtl" as const };
    expect(keyToAction("ArrowDown", v)).toBe("scrollDown");
    expect(keyToAction("ArrowUp", v)).toBe("scrollUp");
    expect(keyToAction("PageDown", v)).toBe("screenDown");
    expect(keyToAction(" ", v)).toBe("screenDown");
    expect(keyToAction(" ", { ...v, shift: true })).toBe("screenUp");
    expect(keyToAction("PageUp", v)).toBe("screenUp");
    expect(keyToAction("ArrowLeft", v)).toBe("prev");
    expect(keyToAction("ArrowRight", v)).toBe("next");
    expect(keyToAction("Home", v)).toBe("first");
    expect(keyToAction("End", v)).toBe("last");
  });
  it("ignores unrelated keys", () => {
    expect(keyToAction("a", paged("rtl"))).toBeNull();
    expect(keyToAction("Tab", paged("ltr"))).toBeNull();
    expect(keyToAction("Enter", { mode: "vertical", direction: "ltr" })).toBeNull();
  });
  it("leaves form fields, focused-control activation and shortcuts alone", () => {
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "BODY" })).toBe(true);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "BUTTON" })).toBe(true);
    expect(shouldHandleKey({ key: " ", tagName: "BUTTON" })).toBe(false);
    expect(shouldHandleKey({ key: "Enter", tagName: "A" })).toBe(false);
    expect(shouldHandleKey({ key: " ", tagName: "DIV", role: "button" })).toBe(false);
    expect(shouldHandleKey({ key: " ", tagName: "DIV" })).toBe(true);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "INPUT" })).toBe(false);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "textarea" })).toBe(false);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "SELECT" })).toBe(false);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "DIV", isContentEditable: true })).toBe(false);
    expect(shouldHandleKey({ key: "ArrowLeft", tagName: "BODY", altKey: true })).toBe(false);
    expect(shouldHandleKey({ key: "ArrowRight", tagName: "BODY", metaKey: true })).toBe(false);
    expect(shouldHandleKey({ key: "End", tagName: "BODY", ctrlKey: true })).toBe(false);
  });
});

describe("tap zones, swipes, double taps", () => {
  it("splits the width into thirds", () => {
    expect(tapZone(10, 300)).toBe("left");
    expect(tapZone(99, 300)).toBe("left");
    expect(tapZone(150, 300)).toBe("middle");
    expect(tapZone(201, 300)).toBe("right");
    expect(tapZone(5, 0)).toBe("middle");
  });
  it("RTL: left third is next; LTR: right third is next; middle toggles the toolbar", () => {
    const rtl = { mode: "paged" as const, direction: "rtl" as const, zoomed: false };
    const ltr = { ...rtl, direction: "ltr" as const };
    expect(tapAction("left", rtl)).toBe("next");
    expect(tapAction("right", rtl)).toBe("prev");
    expect(tapAction("right", ltr)).toBe("next");
    expect(tapAction("left", ltr)).toBe("prev");
    expect(tapAction("middle", rtl)).toBe("toggleToolbar");
  });
  it("taps never turn pages when zoomed or in vertical mode", () => {
    expect(tapAction("left", { mode: "paged", direction: "rtl", zoomed: true })).toBe("toggleToolbar");
    expect(tapAction("right", { mode: "vertical", direction: "ltr", zoomed: false })).toBe("toggleToolbar");
  });
  it("RTL: swipe right is next; LTR: swipe left is next", () => {
    expect(swipeAction(120, 5, "rtl")).toBe("next");
    expect(swipeAction(-120, 5, "rtl")).toBe("prev");
    expect(swipeAction(-120, 5, "ltr")).toBe("next");
    expect(swipeAction(120, 5, "ltr")).toBe("prev");
  });
  it("ignores short or mostly-vertical swipes", () => {
    expect(swipeAction(30, 0, "rtl")).toBeNull();
    expect(swipeAction(80, 90, "rtl")).toBeNull();
  });
  it("detects double taps by time and distance", () => {
    const a = { t: 1000, x: 100, y: 100 };
    expect(isDoubleTap(null, a)).toBe(false);
    expect(isDoubleTap(a, { t: 1200, x: 110, y: 105 })).toBe(true);
    expect(isDoubleTap(a, { t: 1400, x: 100, y: 100 })).toBe(false);
    expect(isDoubleTap(a, { t: 1100, x: 200, y: 100 })).toBe(false);
  });
});

describe("preferences", () => {
  const manifest = { mode: "paged" as const, direction: "rtl" as const };
  it("falls back to the chapter's manifest defaults", () => {
    expect(resolvePrefs({ manifest })).toEqual(manifest);
  });
  it("toolbar choice > URL > saved > manifest, per field", () => {
    expect(
      resolvePrefs({
        choice: { mode: "vertical" },
        url: { mode: "paged", direction: "ltr" },
        saved: { mode: "paged", direction: "rtl" },
        manifest,
      }),
    ).toEqual({ mode: "vertical", direction: "ltr" });
    expect(resolvePrefs({ saved: { mode: "vertical", direction: "ltr" }, manifest })).toEqual({
      mode: "vertical",
      direction: "ltr",
    });
    expect(resolvePrefs({ url: { direction: "ltr" }, saved: { direction: "rtl" }, manifest }).direction).toBe("ltr");
  });
  it("'auto' and junk fall through", () => {
    expect(
      resolvePrefs({ saved: { mode: "auto", direction: "auto" }, manifest: { mode: "vertical", direction: "ltr" } }),
    ).toEqual({ mode: "vertical", direction: "ltr" });
    expect(resolvePrefs({ url: { mode: "sideways" as never }, manifest }).mode).toBe("paged");
  });
  it("uses the account row when signed in and localStorage when anonymous", () => {
    const local = { mode: "vertical" as const, direction: "ltr" as const };
    expect(savedPrefLayer(false, null, local)).toBe(local);
    expect(savedPrefLayer(true, null, local)).toBeNull();
    expect(savedPrefLayer(true, { view_mode: "auto", reading_direction: "ltr" }, local)).toEqual({
      mode: null,
      direction: "ltr",
    });
  });
  it("parses modes and directions strictly", () => {
    expect(parseViewMode("vertical")).toBe("vertical");
    expect(parseViewMode("auto")).toBeNull();
    expect(parseDirection("ltr")).toBe("ltr");
    expect(parseDirection("LTR")).toBeNull();
  });
});

describe("start page", () => {
  it("parses ?page= safely", () => {
    expect(parsePageParam("4")).toBe(4);
    expect(parsePageParam(" 12 ")).toBe(12);
    expect(parsePageParam("0")).toBeNull();
    expect(parsePageParam("-2")).toBeNull();
    expect(parsePageParam("2.5")).toBeNull();
    expect(parsePageParam("abc")).toBeNull();
    expect(parsePageParam("1001")).toBeNull();
    expect(parsePageParam(null)).toBeNull();
  });
  it("?page= wins over saved progress, both clamp to what can be shown", () => {
    expect(startIndex({ pageParam: 3, savedLastPage: 7, boundary: 10 })).toBe(2);
    expect(startIndex({ pageParam: null, savedLastPage: 7, boundary: 10 })).toBe(6);
    expect(startIndex({ pageParam: null, savedLastPage: null, boundary: 10 })).toBe(0);
    // Past the preview: land on the paywall slot, never on a locked page.
    expect(startIndex({ pageParam: 9, savedLastPage: null, boundary: 3 })).toBe(3);
    expect(startIndex({ pageParam: null, savedLastPage: 40, boundary: 12 })).toBe(12);
  });
});

describe("progress", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  const base = { chapterId: "c1", pageCount: 10, entitled: true, previous: null, now };

  it("records the current page and the furthest page seen", () => {
    const p = progressPayload({ ...base, index: 3, boundary: 10 });
    expect(p).toEqual({ chapter_id: "c1", last_page: 4, max_page: 4, updated_at: now.toISOString() });
  });
  it("never lowers max_page when going back", () => {
    const p = progressPayload({ ...base, index: 1, boundary: 10, previous: { max_page: 8, completed_at: null } });
    expect(p?.last_page).toBe(2);
    expect(p?.max_page).toBe(8);
  });
  it("completes on the last page when entitled, keeping an earlier completion time", () => {
    expect(progressPayload({ ...base, index: 9, boundary: 10 })?.completed_at).toBe(now.toISOString());
    expect(progressPayload({ ...base, index: 10, boundary: 10 })?.last_page).toBe(10);
    const earlier = "2026-11-01T00:00:00.000Z";
    expect(
      progressPayload({ ...base, index: 9, boundary: 10, previous: { max_page: 10, completed_at: earlier } })
        ?.completed_at,
    ).toBe(earlier);
  });
  it("omits completed_at before the end (so upsert leaves it unchanged)", () => {
    const p = progressPayload({ ...base, index: 4, boundary: 10 });
    expect(p && "completed_at" in p).toBe(false);
  });
  it("is never complete without entitlement, even with every page readable", () => {
    expect(progressPayload({ ...base, entitled: false, index: 9, boundary: 10 })?.completed_at).toBeUndefined();
    expect(isChapterComplete({ index: 9, boundary: 10, pageCount: 10, entitled: false })).toBe(false);
    expect(isChapterComplete({ index: 9, boundary: 10, pageCount: 10, entitled: true })).toBe(true);
    expect(isChapterComplete({ index: 8, boundary: 10, pageCount: 10, entitled: true })).toBe(false);
    expect(isChapterComplete({ index: 3, boundary: 3, pageCount: 10, entitled: true })).toBe(false);
  });
  it("on the paywall: resume at the first locked page, max only counts shown pages", () => {
    const p = progressPayload({ ...base, entitled: false, index: 3, boundary: 3 });
    expect(p?.last_page).toBe(4);
    expect(p?.max_page).toBe(3);
    expect(p?.completed_at).toBeUndefined();
  });
  it("saves nothing when nothing could be shown", () => {
    expect(progressPayload({ ...base, entitled: false, index: 0, boundary: 0 })).toBeNull();
    expect(progressPayload({ ...base, pageCount: 0, index: 0, boundary: 0 })).toBeNull();
  });
  it("keeps the anonymous progress map bounded, newest first", () => {
    let map = {};
    for (let i = 0; i < 5; i++) {
      map = mergeLocalProgress(
        map,
        `c${i}`,
        { lastPage: 1, maxPage: 1, completedAt: null, updatedAt: `2026-11-2${i}T00:00:00Z` },
        3,
      );
    }
    expect(Object.keys(map).sort()).toEqual(["c2", "c3", "c4"]);
  });
});

describe("spreads, preload, zoom", () => {
  it("detects spreads by flag or landscape dimensions", () => {
    expect(isSpreadPage({ isSpread: true, width: 1000, height: 1500 })).toBe(true);
    expect(isSpreadPage({ isSpread: false, width: 3000, height: 2000 })).toBe(true);
    expect(isSpreadPage({ isSpread: false, width: 1000, height: 1500 })).toBe(false);
    expect(isSpreadPage({ isSpread: false, width: null, height: null })).toBe(false);
  });
  it("lays spreads out full width whatever the fit", () => {
    expect(pageLayout({ isSpread: true, width: null, height: null }, "height")).toBe("spread");
    expect(pageLayout({ isSpread: false, width: 1000, height: 1500 }, "height")).toBe("height");
    expect(pageLayout({ isSpread: false, width: 1000, height: 1500 }, "width")).toBe("width");
  });
  it("gives placeholders an aspect ratio when dimensions are known", () => {
    expect(pageAspect({ width: 1000, height: 1500 })).toBe("1000 / 1500");
    expect(pageAspect({ width: null, height: 1500 })).toBeUndefined();
  });
  it("preloads the next two readable pages and never a locked one", () => {
    const ps = pages(6, 4);
    expect(preloadUrls(ps, 0)).toEqual([ps[1]!.url, ps[2]!.url]);
    expect(preloadUrls(ps, 2)).toEqual([ps[3]!.url]);
    expect(preloadUrls(ps, 3)).toEqual([]);
  });
  it("steps zoom between 100% and 300%", () => {
    expect(zoomIn(1)).toBe(1.25);
    expect(zoomIn(2.5)).toBe(3);
    expect(zoomIn(3)).toBe(3);
    expect(zoomOut(3)).toBe(2.5);
    expect(zoomOut(1.25)).toBe(1);
    expect(zoomOut(1)).toBe(1);
    expect(toggleZoom(1)).toBe(2);
    expect(toggleZoom(2)).toBe(1);
    expect(toggleZoom(1.5)).toBe(1);
  });
});

describe("signed URL lifetime", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  it("re-fetches a minute before expiry, never sooner than 5s from now", () => {
    expect(refreshDelayMs("2026-11-26T12:10:00Z", now)).toBe(9 * 60_000);
    expect(refreshDelayMs("2026-11-26T12:00:30Z", now)).toBe(5_000);
    expect(refreshDelayMs("2026-11-26T11:00:00Z", now)).toBe(5_000);
  });
  it("has no timer without an expiry", () => {
    expect(refreshDelayMs(null, now)).toBeNull();
    expect(refreshDelayMs("garbage", now)).toBeNull();
  });
  it("retries an image once automatically, then asks", () => {
    expect(imageErrorStep(1)).toBe("retry");
    expect(imageErrorStep(2)).toBe("manual");
  });
});

describe("labels and settings-driven links", () => {
  it("describes the position", () => {
    expect(indicatorText(0, pages(10))).toBe("Page 1 of 10");
    expect(indicatorText(10, pages(10))).toBe("End of chapter");
    expect(indicatorText(3, pages(10, 3))).toBe("Preview ended · 3 of 10 pages");
    expect(indicatorText(0, pages(10, 0))).toBe("Premium chapter · 10 pages");
  });
  it("shows the mission message verbatim, else the default", () => {
    expect(missionText({ mission_message: "  Our words.  " }, "Default")).toBe("Our words.");
    expect(missionText({}, "Default")).toBe("Default");
    expect(missionText({ mission_message: " " }, "Default")).toBe("Default");
  });
  it("prefers the chapter's Amazon link, then the store link, https only", () => {
    expect(amazonUrlFor("https://a.example/ch", { amazon: { store_url: "https://a.example/store" } })).toBe(
      "https://a.example/ch",
    );
    expect(amazonUrlFor(null, { amazon: { store_url: "https://a.example/store" } })).toBe("https://a.example/store");
    expect(amazonUrlFor(null, {})).toBeNull();
    expect(amazonUrlFor("javascript:alert(1)", {})).toBeNull();
  });
});

describe("offerSubscribe (end of chapter)", () => {
  it("offers Premium after a free chapter to everyone without it, never to members", async () => {
    const { offerSubscribe } = await import("../src/platform/reader/ReaderPanels");
    const free = { premiumEnabled: true, reason: "free" as const };
    expect(offerSubscribe(free, false, null)).toBe(true); // signed out
    expect(offerSubscribe(free, true, false)).toBe(true); // signed in, no Premium
    expect(offerSubscribe(free, true, true)).toBe(false); // member
    expect(offerSubscribe(free, true, null)).toBe(false); // /api/me not answered yet: no flash
    expect(offerSubscribe({ premiumEnabled: true, reason: "subscriber" }, true, null)).toBe(false);
    expect(offerSubscribe({ premiumEnabled: true, reason: "admin_preview" }, true, false)).toBe(false);
    expect(offerSubscribe({ premiumEnabled: true, reason: "free_window" }, false, null)).toBe(true);
    expect(offerSubscribe({ premiumEnabled: false, reason: "free" }, false, null)).toBe(false);
  });
});
