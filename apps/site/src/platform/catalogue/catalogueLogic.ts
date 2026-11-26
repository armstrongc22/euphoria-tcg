/**
 * Pure catalogue logic (release filtering, grouping, badges, reading state,
 * the chapter page's read CTA). Display only: the Worker manifest decides
 * what a reader can actually open.
 */
import type { ArcRow, ChapterRow, VolumeRow } from "../types";
import { isNew } from "../ui";

/** numeric(7,2) may arrive as "3.00": compare as numbers. */
export function chapterNumber(n: number | string): number {
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? v : 0;
}

/** Released = published with publish_at reached (mirrors RLS + the Worker's isReleased). */
export function isReleasedRow(row: Pick<ChapterRow, "status" | "publish_at">, now = Date.now()): boolean {
  if (row.status !== "published" || !row.publish_at) return false;
  const t = Date.parse(row.publish_at);
  return !Number.isNaN(t) && t <= now;
}

/** Free chapter, or premium chapter past its free_from date. */
export function isFreeNowRow(row: Pick<ChapterRow, "access_level" | "free_from">, now = Date.now()): boolean {
  if (row.access_level === "free") return true;
  if (!row.free_from) return false;
  const t = Date.parse(row.free_from);
  return !Number.isNaN(t) && t <= now;
}

export function sortByNumber<T extends { number: number | string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => chapterNumber(a.number) - chapterNumber(b.number));
}

export interface ArcGroup {
  key: string;
  arc: ArcRow | null;
  chapters: ChapterRow[];
}

export interface VolumeGroup {
  key: string;
  volume: VolumeRow | null;
  arcs: ArcGroup[];
}

/**
 * Volumes by number (chapters without a volume last); inside a volume, arcs in
 * reading order (by their first chapter, then the arc's sort) with chapters
 * outside any arc kept in place; chapters by number throughout.
 */
export function groupChapters(
  chapters: readonly ChapterRow[],
  volumes: readonly VolumeRow[],
  arcs: readonly ArcRow[],
): VolumeGroup[] {
  const volById = new Map(volumes.map((v) => [v.id, v]));
  const arcById = new Map(arcs.map((a) => [a.id, a]));
  const byVolume = new Map<string, { volume: VolumeRow | null; chapters: ChapterRow[] }>();
  for (const ch of sortByNumber(chapters)) {
    const volume = (ch.volume_id && volById.get(ch.volume_id)) || null;
    const key = volume ? volume.id : "none";
    let g = byVolume.get(key);
    if (!g) {
      g = { volume, chapters: [] };
      byVolume.set(key, g);
    }
    g.chapters.push(ch);
  }
  const out: VolumeGroup[] = [];
  for (const [key, g] of byVolume) {
    const arcGroups: ArcGroup[] = [];
    const arcIndex = new Map<string, ArcGroup>();
    for (const ch of g.chapters) {
      const arc = (ch.arc_id && arcById.get(ch.arc_id)) || null;
      // Consecutive arc-less chapters share a group; an arc collects all its chapters.
      const last = arcGroups[arcGroups.length - 1];
      if (!arc) {
        if (last && last.arc === null) last.chapters.push(ch);
        else arcGroups.push({ key: `${key}:none:${arcGroups.length}`, arc: null, chapters: [ch] });
        continue;
      }
      let ag = arcIndex.get(arc.id);
      if (!ag) {
        ag = { key: `${key}:${arc.id}`, arc, chapters: [] };
        arcIndex.set(arc.id, ag);
        arcGroups.push(ag);
      }
      ag.chapters.push(ch);
    }
    arcGroups.sort((a, b) => {
      const d = chapterNumber(a.chapters[0]?.number ?? 0) - chapterNumber(b.chapters[0]?.number ?? 0);
      return d !== 0 ? d : (a.arc?.sort ?? 0) - (b.arc?.sort ?? 0);
    });
    out.push({ key, volume: g.volume, arcs: arcGroups });
  }
  out.sort((a, b) => {
    if (!a.volume) return 1;
    if (!b.volume) return -1;
    return a.volume.number - b.volume.number;
  });
  return out;
}

export type BadgeTone = "free" | "premium" | "new" | "mature";

export interface BadgeSpec {
  tone: BadgeTone;
  label: string;
}

export function chapterBadges(
  row: Pick<ChapterRow, "access_level" | "free_from" | "publish_at" | "mature">,
  now = Date.now(),
): BadgeSpec[] {
  const out: BadgeSpec[] = [];
  if (row.access_level === "free") out.push({ tone: "free", label: "Free" });
  else if (isFreeNowRow(row, now)) out.push({ tone: "free", label: "Free now" });
  else out.push({ tone: "premium", label: "Premium" });
  if (isNew(row.publish_at, now)) out.push({ tone: "new", label: "New" });
  if (row.mature) out.push({ tone: "mature", label: "Mature" });
  return out;
}

export interface ProgressLike {
  last_page: number;
  max_page: number;
  completed_at: string | null;
}

export type ReadState = { kind: "unread" } | { kind: "continue"; page: number } | { kind: "completed" };

export function readState(p: ProgressLike | null | undefined): ReadState {
  if (!p) return { kind: "unread" };
  if (p.completed_at) return { kind: "completed" };
  return { kind: "continue", page: Math.max(1, p.last_page) };
}

export function readStateLabel(s: ReadState): string {
  switch (s.kind) {
    case "unread":
      return "Read";
    case "continue":
      return `Continue p.${s.page}`;
    case "completed":
      return "Completed";
  }
}

export interface ReadCta {
  label: string;
  href: string;
  /** Premium chapter the viewer can only preview. */
  previewOnly: boolean;
  previewPages: number;
}

/** Primary CTA on the chapter page. The reader itself enforces nothing here; the manifest does. */
export function readCta(opts: {
  row: Pick<ChapterRow, "slug" | "access_level" | "free_from" | "preview_pages" | "page_count">;
  viewerPremium: boolean;
  progress: ProgressLike | null;
  now?: number;
}): ReadCta {
  const { row, progress } = opts;
  const base = `/manga/read/${row.slug}`;
  const previewOnly = row.access_level === "premium" && !isFreeNowRow(row, opts.now) && !opts.viewerPremium;
  const previewPages = Math.max(0, Math.min(row.preview_pages, row.page_count));
  if (previewOnly) {
    return {
      label: previewPages > 0 ? "Read the free preview" : "Open chapter",
      href: base,
      previewOnly,
      previewPages,
    };
  }
  if (progress?.completed_at) return { label: "Read again", href: `${base}?page=1`, previewOnly, previewPages };
  if (progress && progress.last_page > 1) {
    return {
      label: `Continue from page ${progress.last_page}`,
      href: `${base}?page=${progress.last_page}`,
      previewOnly,
      previewPages,
    };
  }
  return { label: "Read", href: base, previewOnly, previewPages };
}
