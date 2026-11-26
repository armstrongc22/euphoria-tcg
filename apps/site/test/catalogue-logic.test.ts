/** Catalogue logic: release filtering, grouping, badges, reading state, read CTA. */
import { describe, expect, it } from "vitest";
import {
  chapterBadges,
  chapterNumber,
  groupChapters,
  isFreeNowRow,
  isReleasedRow,
  readCta,
  readState,
  readStateLabel,
  sortByNumber,
} from "../src/platform/catalogue/catalogueLogic";
import type { ArcRow, ChapterRow, VolumeRow } from "../src/platform/types";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function chapter(n: number | string, opts: Partial<ChapterRow> = {}): ChapterRow {
  return {
    id: `ch${n}`,
    series_id: "s",
    volume_id: null,
    arc_id: null,
    number: n,
    slug: `chapter-${String(n).replace(".", "-")}`,
    title: `Title ${n}`,
    summary: null,
    synopsis: null,
    cover_asset_id: null,
    status: "published",
    publish_at: iso(NOW - 30 * DAY),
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
    created_at: iso(NOW - 40 * DAY),
    updated_at: iso(NOW - 40 * DAY),
    ...opts,
  };
}

const vol = (id: string, number: number, title: string | null = null): VolumeRow => ({
  id,
  series_id: "s",
  number,
  title,
  synopsis: null,
  cover_asset_id: null,
  amazon_url: null,
});
const arc = (id: string, title: string, sort = 0): ArcRow => ({
  id,
  series_id: "s",
  slug: id,
  title,
  description: null,
  sort,
});

describe("release filtering", () => {
  it("only published chapters whose publish_at has passed are released", () => {
    expect(isReleasedRow(chapter(1), NOW)).toBe(true);
    expect(isReleasedRow(chapter(2, { publish_at: iso(NOW + DAY) }), NOW)).toBe(false);
    expect(isReleasedRow(chapter(3, { status: "draft" }), NOW)).toBe(false);
    expect(isReleasedRow(chapter(4, { status: "archived" }), NOW)).toBe(false);
    expect(isReleasedRow(chapter(5, { publish_at: null }), NOW)).toBe(false);
  });
  it("free now = free, or premium past free_from", () => {
    expect(isFreeNowRow({ access_level: "free", free_from: null }, NOW)).toBe(true);
    expect(isFreeNowRow({ access_level: "premium", free_from: null }, NOW)).toBe(false);
    expect(isFreeNowRow({ access_level: "premium", free_from: iso(NOW - DAY) }, NOW)).toBe(true);
    expect(isFreeNowRow({ access_level: "premium", free_from: iso(NOW + DAY) }, NOW)).toBe(false);
  });
});

describe("ordering and grouping", () => {
  it("sorts numerically even when numbers arrive as strings", () => {
    const rows = [chapter("10.00"), chapter("2.00"), chapter("2.50"), chapter(1)];
    expect(sortByNumber(rows).map((r) => chapterNumber(r.number))).toEqual([1, 2, 2.5, 10]);
  });
  it("groups by volume number with volume-less chapters last", () => {
    const groups = groupChapters(
      [
        chapter(5, { volume_id: "v2" }),
        chapter(1, { volume_id: "v1" }),
        chapter(9),
        chapter(2, { volume_id: "v1" }),
      ],
      [vol("v2", 2), vol("v1", 1, "Awakening")],
      [],
    );
    expect(groups.map((g) => g.volume?.number ?? null)).toEqual([1, 2, null]);
    expect(groups[0]!.arcs[0]!.chapters.map((c) => c.number)).toEqual([1, 2]);
    expect(groups[0]!.volume?.title).toBe("Awakening");
  });
  it("groups arcs inside a volume in reading order", () => {
    const groups = groupChapters(
      [
        chapter("4.00", { arc_id: "b" }),
        chapter("1.00", { arc_id: "a" }),
        chapter("3.00", { arc_id: "b" }),
        chapter("2.00", { arc_id: "a" }),
        chapter("5.00"),
      ],
      [],
      [arc("b", "Second arc", 2), arc("a", "First arc", 1)],
    );
    expect(groups).toHaveLength(1);
    const arcs = groups[0]!.arcs;
    expect(arcs.map((a) => a.arc?.title ?? null)).toEqual(["First arc", "Second arc", null]);
    expect(arcs[1]!.chapters.map((c) => chapterNumber(c.number))).toEqual([3, 4]);
  });
  it("treats unknown volume/arc ids as ungrouped", () => {
    const groups = groupChapters([chapter(1, { volume_id: "gone", arc_id: "gone" })], [], []);
    expect(groups[0]!.volume).toBeNull();
    expect(groups[0]!.arcs[0]!.arc).toBeNull();
  });
  it("returns nothing for no chapters", () => {
    expect(groupChapters([], [vol("v1", 1)], [arc("a", "A")])).toEqual([]);
  });
});

describe("badges", () => {
  const labels = (row: ChapterRow) => chapterBadges(row, NOW).map((b) => b.label);
  it("free / free now / premium", () => {
    expect(labels(chapter(1))).toEqual(["Free"]);
    expect(labels(chapter(1, { access_level: "premium" }))).toEqual(["Premium"]);
    expect(labels(chapter(1, { access_level: "premium", free_from: iso(NOW - DAY) }))).toEqual(["Free now"]);
    expect(labels(chapter(1, { access_level: "premium", free_from: iso(NOW + DAY) }))).toEqual(["Premium"]);
  });
  it("new for a week after release, and mature", () => {
    expect(labels(chapter(1, { publish_at: iso(NOW - DAY) }))).toEqual(["Free", "New"]);
    expect(labels(chapter(1, { mature: true }))).toEqual(["Free", "Mature"]);
  });
});

describe("reading state", () => {
  it("labels unread / continue / completed", () => {
    expect(readStateLabel(readState(null))).toBe("Read");
    expect(readStateLabel(readState({ last_page: 7, max_page: 9, completed_at: null }))).toBe("Continue p.7");
    expect(readStateLabel(readState({ last_page: 20, max_page: 20, completed_at: iso(NOW) }))).toBe("Completed");
  });
});

describe("read CTA", () => {
  const premium = chapter(3, { access_level: "premium", preview_pages: 4 });
  it("offers the free preview to non-members on premium chapters", () => {
    const cta = readCta({ row: premium, viewerPremium: false, progress: null, now: NOW });
    expect(cta).toMatchObject({ label: "Read the free preview", href: "/manga/read/chapter-3", previewOnly: true });
    expect(cta.previewPages).toBe(4);
  });
  it("caps preview pages at the page count and handles a zero preview", () => {
    expect(readCta({ row: { ...premium, page_count: 2 }, viewerPremium: false, progress: null, now: NOW }).previewPages).toBe(2);
    expect(
      readCta({ row: { ...premium, preview_pages: 0 }, viewerPremium: false, progress: null, now: NOW }).label,
    ).toBe("Open chapter");
  });
  it("members and free chapters read normally, continuing from saved progress", () => {
    expect(readCta({ row: premium, viewerPremium: true, progress: null, now: NOW })).toMatchObject({
      label: "Read",
      previewOnly: false,
    });
    expect(
      readCta({ row: chapter(1), viewerPremium: false, progress: { last_page: 6, max_page: 6, completed_at: null } }),
    ).toMatchObject({ label: "Continue from page 6", href: "/manga/read/chapter-1?page=6" });
    expect(
      readCta({ row: chapter(1), viewerPremium: false, progress: { last_page: 20, max_page: 20, completed_at: iso(NOW) } }),
    ).toMatchObject({ label: "Read again", href: "/manga/read/chapter-1?page=1" });
  });
  it("premium chapters in their free window are not preview-only", () => {
    const freeNow = { ...premium, free_from: iso(NOW - DAY) };
    expect(readCta({ row: freeNow, viewerPremium: false, progress: null, now: NOW }).previewOnly).toBe(false);
  });
});
