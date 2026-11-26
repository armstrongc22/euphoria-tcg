/**
 * Pure reader logic (no React, no DOM, no network) so it can be unit-tested.
 *
 * Model: the reader walks a list of "slots". Slots 0..boundary-1 are the
 * readable pages (those the manifest returned a URL for, in order). Slot
 * `boundary` is the terminal slot: the paywall when the chapter has locked
 * pages, otherwise the chapter-end panel. Locked pages are never slots of
 * their own and are never rendered as images.
 */
import type { Manifest, PublicSettings, ReadingDirection, ViewMode } from "../types";

export type ManifestPage = Manifest["pages"][number];

// ── Settings-driven copy / links ────────────────────────────────────────────

/** The admin's mission message verbatim, else the default (never invented copy). */
export function missionText(settings: PublicSettings, fallback: string): string {
  const m = typeof settings.mission_message === "string" ? settings.mission_message.trim() : "";
  return m !== "" ? m : fallback;
}

/** The chapter's Amazon link, else the store-wide one, else null (no CTA). */
export function amazonUrlFor(chapterUrl: string | null | undefined, settings: PublicSettings): string | null {
  const u = (chapterUrl ?? "").trim() || (settings.amazon?.store_url ?? "").trim();
  return /^https:\/\//i.test(u) ? u : null;
}

// ── Boundary ────────────────────────────────────────────────────────────────

/**
 * Index of the first page the reader may NOT see (locked, or no URL). Every
 * page from here on is withheld, even if a later one were somehow unlocked.
 * Returns pages.length when nothing is locked.
 */
export function readableBoundary(pages: readonly ManifestPage[]): number {
  const i = pages.findIndex((p) => p.locked || !p.url);
  return i === -1 ? pages.length : i;
}

export type TerminalKind = "paywall" | "end";

export function terminalKind(pages: readonly ManifestPage[]): TerminalKind {
  return readableBoundary(pages) < pages.length ? "paywall" : "end";
}

export function clampIndex(index: number, boundary: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), Math.max(0, boundary)));
}

// ── Navigation ──────────────────────────────────────────────────────────────

export type NavAction = "next" | "prev" | "first" | "last";

/** Moves through slots; "last" is the last READABLE page (not the terminal panel). */
export function navigate(index: number, action: NavAction, boundary: number): number {
  switch (action) {
    case "next":
      return clampIndex(index + 1, boundary);
    case "prev":
      return clampIndex(index - 1, boundary);
    case "first":
      return 0;
    case "last":
      return boundary > 0 ? boundary - 1 : 0;
  }
}

/** Physical side → logical step. In right-to-left reading, "next" is on the LEFT. */
export function sideToAction(side: "left" | "right", direction: ReadingDirection): "next" | "prev" {
  if (direction === "rtl") return side === "left" ? "next" : "prev";
  return side === "left" ? "prev" : "next";
}

/** Which step the on-screen left/right buttons take (vertical mode is always back-left, forward-right). */
export function navButtonAction(side: "left" | "right", mode: ViewMode, direction: ReadingDirection): "next" | "prev" {
  if (mode === "vertical") return side === "left" ? "prev" : "next";
  return sideToAction(side, direction);
}

export type ReaderAction =
  | NavAction
  | "scrollDown"
  | "scrollUp"
  | "screenDown"
  | "screenUp"
  | "panLeft"
  | "panRight"
  | "panUp"
  | "panDown";

export interface KeyContext {
  mode: ViewMode;
  direction: ReadingDirection;
  shift?: boolean;
  /** Paged mode with zoom > 100%: arrows pan instead of turning pages. */
  zoomed?: boolean;
}

/** Keyboard → reader action, or null to leave the key to the browser. */
export function keyToAction(key: string, ctx: KeyContext): ReaderAction | null {
  const k = key === "Spacebar" ? " " : key;
  if (k === "Home") return "first";
  if (k === "End") return "last";
  if (ctx.mode === "vertical") {
    switch (k) {
      case "ArrowDown":
        return "scrollDown";
      case "ArrowUp":
        return "scrollUp";
      case "PageDown":
        return "screenDown";
      case "PageUp":
        return "screenUp";
      case " ":
        return ctx.shift ? "screenUp" : "screenDown";
      // Vertical scroll has no horizontal reading flow: left = back, right = forward.
      case "ArrowLeft":
        return "prev";
      case "ArrowRight":
        return "next";
      default:
        return null;
    }
  }
  if (ctx.zoomed) {
    switch (k) {
      case "ArrowLeft":
        return "panLeft";
      case "ArrowRight":
        return "panRight";
      case "ArrowUp":
        return "panUp";
      case "ArrowDown":
        return "panDown";
    }
  }
  switch (k) {
    case "ArrowLeft":
      return sideToAction("left", ctx.direction);
    case "ArrowRight":
      return sideToAction("right", ctx.direction);
    case "ArrowDown":
    case "PageDown":
      return "next";
    case "ArrowUp":
    case "PageUp":
      return "prev";
    case " ":
      return ctx.shift ? "prev" : "next";
    default:
      return null;
  }
}

export interface KeyTarget {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** Upper-case tag name of the event target (e.g. "BUTTON"). */
  tagName?: string;
  isContentEditable?: boolean;
  role?: string | null;
}

/** False when the key belongs to a form control, a focused button, or a browser shortcut. */
export function shouldHandleKey(e: KeyTarget): boolean {
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  const tag = (e.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.isContentEditable) return false;
  const activatesControl = e.key === " " || e.key === "Spacebar" || e.key === "Enter";
  if (activatesControl && (tag === "BUTTON" || tag === "A" || e.role === "button" || e.role === "link")) {
    return false;
  }
  return true;
}

// ── Pointer: tap zones, swipes, double taps ─────────────────────────────────

export type TapZone = "left" | "middle" | "right";

export function tapZone(x: number, width: number): TapZone {
  if (!(width > 0)) return "middle";
  if (x < width / 3) return "left";
  if (x > (width * 2) / 3) return "right";
  return "middle";
}

export function tapAction(
  zone: TapZone,
  ctx: { mode: ViewMode; direction: ReadingDirection; zoomed: boolean },
): "next" | "prev" | "toggleToolbar" {
  if (ctx.mode === "vertical" || ctx.zoomed || zone === "middle") return "toggleToolbar";
  return sideToAction(zone, ctx.direction);
}

/**
 * Horizontal swipe → step. A swipe RIGHT (finger moves left-to-right, dx > 0)
 * reveals the page on the left, which is "next" in right-to-left reading.
 */
export function swipeAction(
  dx: number,
  dy: number,
  direction: ReadingDirection,
  minDistance = 50,
): "next" | "prev" | null {
  if (Math.abs(dx) < minDistance || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  // Content follows the finger: swiping right brings in what was on the left.
  return sideToAction(dx > 0 ? "left" : "right", direction);
}

export interface TapPoint {
  t: number;
  x: number;
  y: number;
}

export function isDoubleTap(prev: TapPoint | null, cur: TapPoint, maxMs = 300, maxDistance = 30): boolean {
  if (!prev) return false;
  const dt = cur.t - prev.t;
  return dt >= 0 && dt <= maxMs && Math.hypot(cur.x - prev.x, cur.y - prev.y) <= maxDistance;
}

// ── Preferences ─────────────────────────────────────────────────────────────

export interface ReaderPrefs {
  mode: ViewMode;
  direction: ReadingDirection;
}

export interface PrefLayer {
  mode?: ViewMode | "auto" | null;
  direction?: ReadingDirection | "auto" | null;
}

export function parseViewMode(v: unknown): ViewMode | null {
  return v === "vertical" || v === "paged" ? v : null;
}

export function parseDirection(v: unknown): ReadingDirection | null {
  return v === "rtl" || v === "ltr" ? v : null;
}

/**
 * Resolution order (each field independently; "auto"/null fall through):
 *   toolbar choice > URL (?mode= / ?dir=) > saved preference (reader_accounts
 *   when signed in, localStorage when anonymous) > the chapter's manifest default.
 */
export function resolvePrefs(input: {
  choice?: PrefLayer | null;
  url?: PrefLayer | null;
  saved?: PrefLayer | null;
  manifest: ReaderPrefs;
}): ReaderPrefs {
  const layers = [input.choice, input.url, input.saved];
  let mode: ViewMode = input.manifest.mode;
  let direction: ReadingDirection = input.manifest.direction;
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    const m = parseViewMode(l?.mode);
    const d = parseDirection(l?.direction);
    if (m) mode = m;
    if (d) direction = d;
  }
  return { mode, direction };
}

/** The saved layer: the account row when signed in, localStorage when anonymous. */
export function savedPrefLayer(
  signedIn: boolean,
  account: { view_mode: string; reading_direction: string } | null,
  local: PrefLayer | null,
): PrefLayer | null {
  if (signedIn) {
    if (!account) return null;
    return { mode: parseViewMode(account.view_mode), direction: parseDirection(account.reading_direction) };
  }
  return local;
}

// ── Start page + progress ───────────────────────────────────────────────────

/** "?page=N" → N (1..1000), otherwise null. */
export function parsePageParam(raw: string | null | undefined): number | null {
  if (raw == null || !/^\d{1,4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= 1000 ? n : null;
}

/** ?page= wins, then the saved last page, then page 1; clamped to what can be shown. */
export function startIndex(opts: { pageParam: number | null; savedLastPage: number | null; boundary: number }): number {
  const page = opts.pageParam ?? opts.savedLastPage ?? 1;
  return clampIndex(page - 1, opts.boundary);
}

/** The reader has reached the last page of a chapter they are entitled to. */
export function isChapterComplete(opts: {
  index: number;
  boundary: number;
  pageCount: number;
  entitled: boolean;
}): boolean {
  return opts.entitled && opts.pageCount > 0 && opts.boundary === opts.pageCount && opts.index >= opts.pageCount - 1;
}

export interface ProgressPayload {
  chapter_id: string;
  last_page: number;
  max_page: number;
  updated_at: string;
  /** Present only when the chapter is complete (an omitted column is left unchanged by upsert). */
  completed_at?: string;
}

const clampPage = (n: number): number => Math.max(1, Math.min(1000, Math.trunc(n)));

/**
 * Row for manga_reading_progress (signed in) or the local copy (anonymous).
 * Null when nothing readable has been shown (no pages, or a zero-page preview).
 * On the paywall slot last_page is the first locked page, so a reader who
 * subscribes resumes exactly where the preview stopped; max_page only counts
 * pages actually shown.
 */
export function progressPayload(opts: {
  chapterId: string;
  index: number;
  boundary: number;
  pageCount: number;
  entitled: boolean;
  previous: { max_page: number; completed_at: string | null } | null;
  now: Date;
}): ProgressPayload | null {
  const { index, boundary, pageCount } = opts;
  if (pageCount <= 0 || boundary <= 0) return null;
  const lastPage = clampPage(Math.min(index + 1, pageCount));
  const seen = Math.min(index + 1, boundary);
  const maxPage = clampPage(Math.max(opts.previous?.max_page ?? 1, seen));
  const out: ProgressPayload = {
    chapter_id: opts.chapterId,
    last_page: lastPage,
    max_page: maxPage,
    updated_at: opts.now.toISOString(),
  };
  if (isChapterComplete({ index, boundary, pageCount, entitled: opts.entitled })) {
    out.completed_at = opts.previous?.completed_at ?? opts.now.toISOString();
  }
  return out;
}

// ── Pages: spreads, preload, zoom ───────────────────────────────────────────

/** Two-page spread: flagged by the publisher, or clearly landscape artwork. */
export function isSpreadPage(p: Pick<ManifestPage, "isSpread" | "width" | "height">): boolean {
  if (p.isSpread) return true;
  return p.width != null && p.height != null && p.height > 0 && p.width > p.height * 1.2;
}

export type FitMode = "width" | "height";

/** How a page is laid out in paged mode: spreads always span the full width. */
export function pageLayout(p: Pick<ManifestPage, "isSpread" | "width" | "height">, fit: FitMode): "spread" | FitMode {
  return isSpreadPage(p) ? "spread" : fit;
}

/** CSS aspect-ratio for a page placeholder, when dimensions are known. */
export function pageAspect(p: Pick<ManifestPage, "width" | "height">): string | undefined {
  return p.width && p.height ? `${p.width} / ${p.height}` : undefined;
}

/** Signed URLs of the next `count` readable pages (never a locked page). */
export function preloadUrls(pages: readonly ManifestPage[], index: number, count = 2): string[] {
  const boundary = readableBoundary(pages);
  const out: string[] = [];
  for (let i = index + 1; i <= index + count && i < boundary; i++) {
    const url = pages[i]?.url;
    if (url) out.push(url);
  }
  return out;
}

export const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3] as const;
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 3;

export function zoomIn(z: number): number {
  return ZOOM_STEPS.find((s) => s > z + 1e-9) ?? ZOOM_MAX;
}

export function zoomOut(z: number): number {
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    const s = ZOOM_STEPS[i]!;
    if (s < z - 1e-9) return s;
  }
  return ZOOM_MIN;
}

/** Double-click / double-tap: 2× when at 100%, back to 100% otherwise. */
export function toggleZoom(z: number): number {
  return z > 1 + 1e-9 ? 1 : 2;
}

// ── Signed URL lifetime + image errors ──────────────────────────────────────

const MAX_TIMEOUT = 2_147_483_647;

/**
 * Delay before re-fetching the manifest so signed URLs never expire under the
 * reader: `leadMs` before expiry, at least `minMs` from now. Null without expiry.
 */
export function refreshDelayMs(expiresAt: string | null, nowMs: number, leadMs = 60_000, minMs = 5_000): number | null {
  if (!expiresAt) return null;
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp)) return null;
  return Math.min(MAX_TIMEOUT, Math.max(minMs, exp - nowMs - leadMs));
}

/** One automatic retry per page (re-sign via a manifest refresh), then a manual Reload. */
export function imageErrorStep(failures: number): "retry" | "manual" {
  return failures <= 1 ? "retry" : "manual";
}

// ── Labels ──────────────────────────────────────────────────────────────────

export function indicatorText(index: number, pages: readonly ManifestPage[]): string {
  const boundary = readableBoundary(pages);
  const total = pages.length;
  if (index < boundary) return `Page ${index + 1} of ${total}`;
  if (boundary < total) {
    return boundary === 0 ? `Premium chapter · ${total} pages` : `Preview ended · ${boundary} of ${total} pages`;
  }
  return "End of chapter";
}

/** Local (anonymous) progress map, newest first, capped. */
export interface LocalProgressEntry {
  lastPage: number;
  maxPage: number;
  completedAt: string | null;
  updatedAt: string;
}

export function mergeLocalProgress(
  map: Record<string, LocalProgressEntry>,
  chapterId: string,
  entry: LocalProgressEntry,
  cap = 100,
): Record<string, LocalProgressEntry> {
  const next: Record<string, LocalProgressEntry> = { ...map, [chapterId]: entry };
  const keys = Object.keys(next);
  if (keys.length <= cap) return next;
  keys.sort((a, b) => next[b]!.updatedAt.localeCompare(next[a]!.updatedAt));
  const kept: Record<string, LocalProgressEntry> = {};
  for (const k of keys.slice(0, cap)) kept[k] = next[k]!;
  return kept;
}
