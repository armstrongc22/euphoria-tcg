/**
 * Public manga pages: pure logic (released/featured/latest selection, badges,
 * settings parsing, roadmap grouping + progress, legal copy segments).
 */
import { describe, expect, it } from "vitest";
import {
  amazonStoreUrl,
  chapterBadges,
  groupRoadmap,
  isFreeNow,
  isReleased,
  kickstarterInfo,
  latestChapters,
  missionText,
  pickFeatured,
  planChoices,
  premiumInfo,
  progressPercent,
  releasedChapters,
  roadmapCategoryLabel,
  upcomingSorted,
  type HubChapter,
} from "../src/platform/pages/hubLogic";
import {
  DRAFT_BANNER,
  legalDocument,
  legalSegments,
} from "../src/platform/pages/legalContent";
import { DEFAULT_MISSION } from "../src/platform/settings";
import type { RoadmapItem } from "../src/platform/types";

const NOW = Date.parse("2026-11-26T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number): string => new Date(NOW + offsetDays * DAY).toISOString();

let n = 0;
const chapter = (over: Partial<HubChapter> = {}): HubChapter => {
  n += 1;
  return {
    id: `c${n}`,
    slug: `chapter-${n}`,
    number: n,
    title: `Chapter ${n}`,
    summary: null,
    cover_asset_id: null,
    status: "published",
    publish_at: iso(-30),
    access_level: "premium",
    free_from: null,
    preview_pages: 3,
    mature: false,
    featured: false,
    ...over,
  };
};

describe("released chapters", () => {
  it("released = published AND publish_at reached", () => {
    expect(isReleased(chapter(), NOW)).toBe(true);
    expect(isReleased(chapter({ publish_at: iso(1) }), NOW)).toBe(false);
    expect(isReleased(chapter({ status: "draft" }), NOW)).toBe(false);
    expect(isReleased(chapter({ status: "archived" }), NOW)).toBe(false);
    expect(isReleased(chapter({ publish_at: null }), NOW)).toBe(false);
  });

  it("sorts newest release first and drops drafts/scheduled rows admins can see", () => {
    const a = chapter({ publish_at: iso(-10) });
    const b = chapter({ publish_at: iso(-2) });
    const draft = chapter({ status: "draft", publish_at: iso(-1) });
    const scheduled = chapter({ publish_at: iso(3) });
    expect(releasedChapters([a, draft, b, scheduled], NOW).map((c) => c.id)).toEqual([b.id, a.id]);
  });

  it("featured = latest released featured chapter, else latest released", () => {
    const old = chapter({ publish_at: iso(-20), featured: true });
    const newer = chapter({ publish_at: iso(-5) });
    const draftFeatured = chapter({ status: "draft", featured: true, publish_at: iso(-1) });
    expect(pickFeatured([old, newer, draftFeatured], NOW)?.id).toBe(old.id);
    expect(pickFeatured([newer, chapter({ publish_at: iso(-9) })], NOW)?.id).toBe(newer.id);
    expect(pickFeatured([draftFeatured], NOW)).toBeNull();
    expect(pickFeatured([], NOW)).toBeNull();
  });

  it("latest is capped (default 6)", () => {
    const many = Array.from({ length: 9 }, (_, i) => chapter({ publish_at: iso(-i - 1) }));
    expect(latestChapters(many, 6, NOW)).toHaveLength(6);
    expect(latestChapters(many, 6, NOW)[0]?.id).toBe(many[0]?.id);
    expect(latestChapters([], 6, NOW)).toEqual([]);
  });
});

describe("badges", () => {
  it("free vs premium, including a premium chapter's free window", () => {
    expect(isFreeNow({ access_level: "free", free_from: null }, NOW)).toBe(true);
    expect(isFreeNow({ access_level: "premium", free_from: null }, NOW)).toBe(false);
    expect(isFreeNow({ access_level: "premium", free_from: iso(-1) }, NOW)).toBe(true);
    expect(isFreeNow({ access_level: "premium", free_from: iso(1) }, NOW)).toBe(false);
  });

  it("New for 7 days, Mature when flagged", () => {
    const labels = (c: HubChapter) => chapterBadges(c, NOW).map((b) => b.label);
    expect(labels(chapter({ publish_at: iso(-2), access_level: "free" }))).toEqual(["Free", "New"]);
    expect(labels(chapter({ publish_at: iso(-8), mature: true }))).toEqual(["Premium", "Mature"]);
  });

  it("upcoming: future only, soonest first", () => {
    const rows = [{ publish_at: iso(5) }, { publish_at: iso(-1) }, { publish_at: iso(2) }];
    expect(upcomingSorted(rows, NOW).map((r) => r.publish_at)).toEqual([iso(2), iso(5)]);
  });
});

describe("settings", () => {
  it("mission message verbatim, else the default", () => {
    expect(missionText({})).toBe(DEFAULT_MISSION);
    expect(missionText({ mission_message: "   " })).toBe(DEFAULT_MISSION);
    expect(missionText({ mission_message: "Exactly this.\nLine two." })).toBe("Exactly this.\nLine two.");
  });

  it("premium info never invents a price or benefits", () => {
    expect(premiumInfo({})).toEqual({
      enabled: false, name: "EUPHORIA Premium", priceLabel: null, yearlyPriceLabel: null, yearlySavingsLabel: null,
      benefits: [],
    });
    expect(
      premiumInfo({
        premium_enabled: true,
        premium_name: "Inner Circle",
        premium_price_label: "$4.99 / month",
        premium_price_label_yearly: " $49.99 / year ",
        premium_yearly_savings_label: "About two months free",
        premium_benefits: ["A", "", "B"],
      }),
    ).toEqual({
      enabled: true, name: "Inner Circle", priceLabel: "$4.99 / month", yearlyPriceLabel: "$49.99 / year",
      yearlySavingsLabel: "About two months free", benefits: ["A", "B"],
    });
  });

  it("offers the plans the Worker sells, labelled from the settings", () => {
    const info = premiumInfo({
      premium_price_label: "$4.99 / month",
      premium_price_label_yearly: "$49.99 / year",
      premium_yearly_savings_label: "About two months free",
    });
    expect(planChoices(info, ["monthly", "yearly"])).toEqual([
      { plan: "monthly", name: "Monthly", priceLabel: "$4.99 / month", note: null },
      { plan: "yearly", name: "Annual", priceLabel: "$49.99 / year", note: "About two months free" },
    ]);
    // The savings note is the admin's to set (or clear), never computed here.
    expect(planChoices(premiumInfo({ premium_price_label_yearly: "$49.99 / year" }), ["monthly", "yearly"])[1]?.note).toBeNull();
    // A yearly label alone doesn't put yearly on sale: the Worker decides.
    expect(planChoices(info, ["monthly"]).map((c) => c.plan)).toEqual(["monthly"]);
    // An older Worker that doesn't list plans sells monthly only.
    expect(planChoices(info, undefined).map((c) => c.plan)).toEqual(["monthly"]);
    expect(planChoices(info, []).map((c) => c.plan)).toEqual(["monthly"]);
    // No label is never invented.
    expect(planChoices(premiumInfo({}), ["monthly", "yearly"]).map((c) => c.priceLabel)).toEqual([null, null]);
  });

  it("Kickstarter / Amazon links must be https", () => {
    expect(kickstarterInfo({})).toEqual({ url: null, status: "prelaunch" });
    expect(kickstarterInfo({ kickstarter: { url: "https://www.kickstarter.com/projects/x/y", status: "live" } })).toEqual({
      url: "https://www.kickstarter.com/projects/x/y",
      status: "live",
    });
    expect(kickstarterInfo({ kickstarter: { url: "javascript:alert(1)", status: "live" } }).url).toBeNull();
    expect(amazonStoreUrl({ amazon: { store_url: null } })).toBeNull();
    expect(amazonStoreUrl({ amazon: { store_url: "http://amazon.example" } })).toBeNull();
    expect(amazonStoreUrl({ amazon: { store_url: "https://www.amazon.com/stores/x" } })).toBe(
      "https://www.amazon.com/stores/x",
    );
  });
});

describe("roadmap", () => {
  const item = (over: Partial<RoadmapItem>): RoadmapItem => ({
    id: Math.random().toString(36).slice(2),
    category: "manga",
    title: "Item",
    body: null,
    status: "planned",
    goal_amount_cents: null,
    current_amount_cents: null,
    amount_note: null,
    image_asset_id: null,
    sort: 0,
    published: true,
    published_at: null,
    ...over,
  });

  it("groups published items by category in a fixed order with human labels", () => {
    const groups = groupRoadmap([
      item({ category: "rpg", title: "RPG" }),
      item({ category: "artist_hiring", title: "Hire inker", sort: 2 }),
      item({ category: "artist_hiring", title: "Hire colorist", sort: 1 }),
      item({ category: "manga", title: "Hidden", published: false }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["Artist hiring", "The RPG"]);
    expect(groups[0]?.items.map((i) => i.title)).toEqual(["Hire colorist", "Hire inker"]);
    expect(roadmapCategoryLabel("funding_milestone")).toBe("Funding milestones");
  });

  it("progress percent is clamped 0–100 and only exists with a goal AND a current amount", () => {
    expect(progressPercent(2500, 10000)).toBe(25);
    expect(progressPercent(15000, 10000)).toBe(100);
    expect(progressPercent(-5, 10000)).toBe(0);
    expect(progressPercent(1, 3)).toBe(33.3);
    expect(progressPercent(null, 10000)).toBeNull();
    expect(progressPercent(500, null)).toBeNull();
    expect(progressPercent(500, 0)).toBeNull();
  });
});

describe("legal copy", () => {
  it("splits contact slots and to-be-confirmed markers", () => {
    expect(legalSegments("Email {contact} today. [refund policy to be confirmed]")).toEqual([
      { kind: "text", text: "Email " },
      { kind: "contact" },
      { kind: "text", text: " today. " },
      { kind: "todo", text: "[refund policy to be confirmed]" },
    ]);
  });

  it("subscription terms use the price label in a sentence, and carry the required placeholders", () => {
    const withPrice = legalDocument("subscription", { premiumName: "EUPHORIA Premium", priceLabel: "$4.99 / month" });
    const text = JSON.stringify(withPrice);
    expect(text).toContain("currently $4.99 / month");
    expect(text).toContain("[refund policy to be confirmed]");
    expect(text).toContain("[confirm at launch]");
    expect(text).toMatch(/renews automatically every month/);
    expect(text).not.toContain("Switching plans");
    expect(text).toContain("US dollars before tax");
    expect(text).toContain("Premium without a subscription");
    expect(text).toContain("your first payment is taken when that access ends");
    const noPrice = JSON.stringify(legalDocument("subscription", { premiumName: "EUPHORIA Premium", priceLabel: null }));
    expect(noPrice).not.toContain("currently");
  });

  it("subscription terms cover yearly billing once a yearly label is set", () => {
    const text = JSON.stringify(
      legalDocument("subscription", {
        premiumName: "EUPHORIA Premium", priceLabel: "$4.99 / month", yearlyPriceLabel: "$49.99 / year",
      }),
    );
    expect(text).toContain("currently $4.99 / month or $49.99 / year");
    expect(text).toContain("a monthly or annual subscription");
    expect(text).toContain("Both plans unlock exactly the same chapters");
    expect(text).toContain("every month or every year");
    expect(text).toContain("Switching plans");
    expect(text).not.toMatch(/renews automatically every month,/);
  });

  it("drafts never hardcode an email address", () => {
    for (const doc of ["terms", "privacy", "subscription"] as const) {
      const text = JSON.stringify(legalDocument(doc, { premiumName: "P", priceLabel: null }));
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(text).toContain("{contact}");
    }
    expect(DRAFT_BANNER).toBe("Draft — pending legal review. Not yet in effect.");
  });
});
