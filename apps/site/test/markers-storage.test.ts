/**
 * @vitest-environment jsdom
 *
 * The map's saved marker set. An untouched starter set is never stored, and a
 * stored copy of an earlier release's starter set gives way to the current one,
 * so marker updates reach returning visitors. A visitor's own edits are kept.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  STARTER_MARKERS,
  STORAGE_KEY,
  SUPERSEDED_STARTER_FINGERPRINTS,
  isStarterSet,
  loadMarkers,
  markersFingerprint,
  parseMarkers,
  saveMarkers,
  serializeMarkers,
} from "../src/map/markers";
import superseded from "./fixtures/map-superseded-starter-sets.json";

/** What each earlier release left in storage after a first visit (generated from git history). */
const SUPERSEDED = superseded as { release: string; stored: unknown[] }[];

afterEach(() => localStorage.clear());

describe("saved marker set", () => {
  it("shows the starter set on a first visit and stores nothing for it", () => {
    const markers = loadMarkers();
    expect(markers).toEqual(STARTER_MARKERS);
    saveMarkers(markers);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("removes a stored copy once the set is back to the starter set", () => {
    localStorage.setItem(STORAGE_KEY, "[]");
    saveMarkers([...STARTER_MARKERS]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("recognises the starter set in any key or marker order", () => {
    const reordered = [...STARTER_MARKERS]
      .reverse()
      .map((m) => Object.fromEntries(Object.entries(m).reverse()) as typeof m);
    expect(isStarterSet(reordered)).toBe(true);
    expect(isStarterSet(STARTER_MARKERS.slice(1))).toBe(false);
  });

  it("keeps a visitor's own edits", () => {
    const edited = STARTER_MARKERS.map((m, i) => (i === 0 ? { ...m, x: m.x + 7 } : m));
    saveMarkers(edited);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(serializeMarkers(edited));
    expect(loadMarkers()).toEqual(edited);
  });

  it("replaces every earlier release's stored starter set with the current one", () => {
    expect(SUPERSEDED.map((s) => s.release)).toEqual(["1a7ffdf", "f1c88f0", "f6284de", "1f9b2dd"]);
    for (const { release, stored } of SUPERSEDED) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored, null, 2));
      expect(loadMarkers(), release).toEqual(STARTER_MARKERS);
    }
  });

  it("fingerprints exactly the superseded sets, never the current one", () => {
    const fingerprints = SUPERSEDED.map(({ stored }) => {
      const parsed = parseMarkers(JSON.stringify(stored));
      if (!parsed.ok) throw new Error(parsed.error);
      return markersFingerprint(parsed.markers);
    });
    expect(new Set(fingerprints)).toEqual(SUPERSEDED_STARTER_FINGERPRINTS);
    expect(SUPERSEDED_STARTER_FINGERPRINTS.has(markersFingerprint(STARTER_MARKERS))).toBe(false);
  });

  it("falls back to the starter set when storage holds something invalid", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    expect(loadMarkers()).toEqual(STARTER_MARKERS);
  });
});
