/**
 * Pure helpers for the public manga pages (hub, Premium, roadmap, legal):
 * which chapters count as released, featured/latest selection, badges,
 * roadmap grouping + progress, and reading the admin-edited site settings.
 *
 * Nothing here invents numbers: money and progress appear only from values an
 * administrator entered.
 */
import { DEFAULT_MISSION } from "../settings";
import type { ChapterRow, Plan, PublicSettings, RoadmapCategory, RoadmapItem } from "../types";

/** The chapter columns the hub reads. */
export type HubChapter = Pick<
  ChapterRow,
  | "id"
  | "slug"
  | "number"
  | "title"
  | "summary"
  | "cover_asset_id"
  | "status"
  | "publish_at"
  | "access_level"
  | "free_from"
  | "preview_pages"
  | "mature"
  | "featured"
>;

function time(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return Date.parse(iso);
}

/** Released = published AND publish_at reached. (RLS lets admins see drafts; filter anyway.) */
export function isReleased(ch: Pick<ChapterRow, "status" | "publish_at">, now: number = Date.now()): boolean {
  const t = time(ch.publish_at);
  return ch.status === "published" && !Number.isNaN(t) && t <= now;
}

/** Released chapters, newest release first (ties: higher chapter number first). */
export function releasedChapters<T extends Pick<ChapterRow, "status" | "publish_at" | "number">>(
  rows: readonly T[],
  now: number = Date.now(),
): T[] {
  return rows
    .filter((r) => isReleased(r, now))
    .sort((a, b) => time(b.publish_at) - time(a.publish_at) || Number(b.number) - Number(a.number));
}

/** Latest released chapter marked featured, else the latest released chapter. */
export function pickFeatured<T extends Pick<ChapterRow, "status" | "publish_at" | "number" | "featured">>(
  rows: readonly T[],
  now: number = Date.now(),
): T | null {
  const released = releasedChapters(rows, now);
  return released.find((r) => r.featured) ?? released[0] ?? null;
}

export function latestChapters<T extends Pick<ChapterRow, "status" | "publish_at" | "number">>(
  rows: readonly T[],
  limit = 6,
  now: number = Date.now(),
): T[] {
  return releasedChapters(rows, now).slice(0, Math.max(0, limit));
}

/** Free for everyone right now: a free chapter, or a premium one whose free window has opened. */
export function isFreeNow(ch: Pick<ChapterRow, "access_level" | "free_from">, now: number = Date.now()): boolean {
  if (ch.access_level === "free") return true;
  const t = time(ch.free_from);
  return !Number.isNaN(t) && t <= now;
}

export type BadgeTone = "free" | "premium" | "new" | "mature";

export function chapterBadges(
  ch: Pick<ChapterRow, "access_level" | "free_from" | "publish_at" | "mature">,
  now: number = Date.now(),
): Array<{ tone: BadgeTone; label: string }> {
  const out: Array<{ tone: BadgeTone; label: string }> = [];
  out.push(isFreeNow(ch, now) ? { tone: "free", label: "Free" } : { tone: "premium", label: "Premium" });
  const t = time(ch.publish_at);
  if (!Number.isNaN(t) && t <= now && now - t < 7 * 24 * 60 * 60 * 1000) out.push({ tone: "new", label: "New" });
  if (ch.mature) out.push({ tone: "mature", label: "Mature" });
  return out;
}

/** Announced chapters that are still in the future, soonest first. */
export function upcomingSorted<T extends { publish_at: string }>(rows: readonly T[], now: number = Date.now()): T[] {
  return rows
    .filter((r) => {
      const t = time(r.publish_at);
      return !Number.isNaN(t) && t > now;
    })
    .sort((a, b) => time(a.publish_at) - time(b.publish_at));
}

// ── Settings ─────────────────────────────────────────────────────────────────

/** The admin's mission message verbatim, or the default copy. */
export function missionText(settings: PublicSettings): string {
  const m = settings.mission_message;
  return typeof m === "string" && m.trim() !== "" ? m : DEFAULT_MISSION;
}

export interface PremiumInfo {
  enabled: boolean;
  name: string;
  /** Display-only label exactly as the admin set it; null when unset (never invented). */
  priceLabel: string | null;
  /** The annual plan's label, likewise. */
  yearlyPriceLabel: string | null;
  /** The note beside the annual plan ("About two months free"), likewise. */
  yearlySavingsLabel: string | null;
  benefits: string[];
}

const label = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function premiumInfo(settings: PublicSettings): PremiumInfo {
  const name = typeof settings.premium_name === "string" && settings.premium_name.trim() !== "" ? settings.premium_name.trim() : "EUPHORIA Premium";
  const benefits = Array.isArray(settings.premium_benefits)
    ? settings.premium_benefits.filter((b): b is string => typeof b === "string" && b.trim() !== "")
    : [];
  return {
    enabled: settings.premium_enabled === true,
    name,
    priceLabel: label(settings.premium_price_label),
    yearlyPriceLabel: label(settings.premium_price_label_yearly),
    yearlySavingsLabel: label(settings.premium_yearly_savings_label),
    benefits,
  };
}

export interface PlanChoice {
  plan: Plan;
  name: string;
  priceLabel: string | null;
  /** A short note shown with the plan (the annual savings), or null. */
  note: string | null;
}

/**
 * The plans to offer: what the Worker sells (monthly if it doesn't say),
 * labelled from the settings. Both plans give exactly the same Premium access.
 */
export function planChoices(info: PremiumInfo, offered: readonly Plan[] | undefined): [PlanChoice, ...PlanChoice[]] {
  const choice = (plan: Plan): PlanChoice =>
    plan === "yearly"
      ? { plan, name: "Annual", priceLabel: info.yearlyPriceLabel, note: info.yearlySavingsLabel }
      : { plan, name: "Monthly", priceLabel: info.priceLabel, note: null };
  const [first = "monthly", ...rest] = offered ?? [];
  return [choice(first), ...rest.map(choice)];
}

/** Only https URLs from settings become external links. */
export function httpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface KickstarterInfo {
  url: string | null;
  status: "prelaunch" | "live" | "ended";
}

export function kickstarterInfo(settings: PublicSettings): KickstarterInfo {
  const ks = settings.kickstarter;
  const status = ks && (ks.status === "live" || ks.status === "ended") ? ks.status : "prelaunch";
  return { url: httpsUrl(ks?.url ?? null), status };
}

export function amazonStoreUrl(settings: PublicSettings): string | null {
  return httpsUrl(settings.amazon?.store_url ?? null);
}

// ── Roadmap ──────────────────────────────────────────────────────────────────

export const ROADMAP_CATEGORIES: ReadonlyArray<{ category: RoadmapCategory; label: string }> = [
  { category: "manga", label: "The manga" },
  { category: "artist_hiring", label: "Artist hiring" },
  { category: "commissioned_art", label: "Commissioned art" },
  { category: "production_update", label: "Production updates" },
  { category: "funding_milestone", label: "Funding milestones" },
  { category: "rpg", label: "The RPG" },
];

export function roadmapCategoryLabel(category: string): string {
  return ROADMAP_CATEGORIES.find((c) => c.category === category)?.label ?? "Updates";
}

export const ROADMAP_STATUS: Record<RoadmapItem["status"], { label: string; tone: "neutral" | "scheduled" | "free" }> = {
  planned: { label: "Planned", tone: "neutral" },
  in_progress: { label: "In progress", tone: "scheduled" },
  done: { label: "Done", tone: "free" },
};

export interface RoadmapGroup {
  category: RoadmapCategory;
  label: string;
  items: RoadmapItem[];
}

/** Published items grouped by category (fixed order), each group sorted by `sort` then newest. */
export function groupRoadmap(items: readonly RoadmapItem[]): RoadmapGroup[] {
  const groups: RoadmapGroup[] = [];
  for (const { category, label } of ROADMAP_CATEGORIES) {
    const list = items
      .filter((i) => i.published && i.category === category)
      .sort(
        (a, b) =>
          a.sort - b.sort ||
          (Number.isNaN(time(b.published_at)) ? 0 : time(b.published_at)) -
            (Number.isNaN(time(a.published_at)) ? 0 : time(a.published_at)) ||
          a.title.localeCompare(b.title),
      );
    if (list.length > 0) groups.push({ category, label, items: list });
  }
  return groups;
}

/** Percent of goal reached, clamped to 0–100; null when there is no usable goal or current amount. */
export function progressPercent(current: number | null | undefined, goal: number | null | undefined): number | null {
  if (goal === null || goal === undefined || !Number.isFinite(goal) || goal <= 0) return null;
  if (current === null || current === undefined || !Number.isFinite(current)) return null;
  const pct = (current / goal) * 100;
  return Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
}
