/**
 * Pure helpers for the publishing dashboard (no DOM, no network) so they can be
 * unit-tested. Limits mirror the CHECK constraints in
 * supabase/migrations/20261126170000_manga_platform.sql and the upload limits
 * in apps/edge/src/routes/admin.ts. The database and Worker remain the
 * authority; these only give the admin earlier, friendlier feedback.
 */
import type { AccessLevel, ChapterRow, ChapterStatus, GrantKind, MediaAsset, ReadingDirection, ViewMode } from "../types";

// ── Text ─────────────────────────────────────────────────────────────────────

/** Length as Postgres char_length counts it (code points, not UTF-16 units). */
export function charLen(s: string): number {
  return [...s].length;
}

/** Trimmed value, or null when empty. */
export function textOrNull(s: string): string | null {
  const t = s.trim();
  return t === "" ? null : t;
}

// ── Natural sort ─────────────────────────────────────────────────────────────

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** "page2" before "page10"; case-insensitive, with a stable tie-break. */
export function naturalCompare(a: string, b: string): number {
  const c = collator.compare(a, b);
  if (c !== 0) return c;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Returns a new array sorted naturally by `name`. */
export function naturalSortByName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((x, y) => naturalCompare(x.name, y.name));
}

// ── Slugs ────────────────────────────────────────────────────────────────────

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Lowercase ASCII words joined by single hyphens, at most `max` characters. */
export function slugify(input: string, max = 120): string {
  const base = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.slice(0, max).replace(/-+$/g, "");
}

export function isValidSlug(s: string, max = 120): boolean {
  return s.length > 0 && s.length <= max && SLUG_RE.test(s);
}

/** Canonical display of a chapter number: "3", "3.5" (from "3.50" / 3.5). */
export function normalizeChapterNumber(n: number | string): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

/** "chapter-3-the-awakening" / "chapter-3-5-interlude". */
export function suggestChapterSlug(number: string, title: string): string {
  const num = number.trim() === "" || !Number.isFinite(Number(number)) ? "" : normalizeChapterNumber(number);
  const parts = ["chapter", num, title].filter((p) => p.trim() !== "").join(" ");
  return slugify(parts, 120);
}

// ── Admin gate ───────────────────────────────────────────────────────────────

/**
 * my_admin_status(): the caller's OWN status only. Admin access takes three
 * steps: the password (signing in), the admin's 7-digit PIN, and a code emailed
 * to the admin mailbox. is_admin is true once this sign-in session is unlocked.
 */
export interface MyAdminStatus {
  is_admin_account: boolean;
  pin_set: boolean;
  /** Set while five wrong PINs keep it locked. */
  pin_locked_until: string | null;
  /** When this session's unlock ends (8 hours after it). */
  unlocked_until: string | null;
  is_admin: boolean;
}

/** setup: no PIN yet (first time); unlock: the PIN and the emailed code. */
export type AdminGate = "denied" | "setup" | "unlock" | "admin";

/** What the dashboard shows (convenience only; Postgres enforces). */
export function gateFromStatus(s: Partial<MyAdminStatus> | null | undefined): AdminGate {
  if (!s || s.is_admin_account !== true) return "denied";
  if (s.is_admin === true) return "admin";
  return s.pin_set === true ? "unlock" : "setup";
}

export const PIN_LENGTH = 7;
export const CODE_LENGTH = 8;

/** A 7-digit PIN, or null. */
export const cleanPin = (v: string): string | null => (/^[0-9]{7}$/.test(v) ? v : null);

/**
 * A PIN anyone would try first: one digit repeated, or a run up or down
 * (1234567, 9876543). Checked in the browser only, when the PIN is chosen.
 */
export function weakPin(pin: string): boolean {
  const d = [...pin].map(Number);
  const steps = new Set(d.slice(1).map((x, i) => (x - d[i]! + 10) % 10));
  return steps.size === 1 && [0, 1, 9].includes([...steps][0]!);
}

/** The emailed code as typed ("1234 5678" or "1234-5678" too), or null. */
export function cleanCode(v: string): string | null {
  const c = v.replace(/[\s-]/g, "");
  return /^[0-9]{8}$/.test(c) ? c : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Clock time for a lock or an unlock's end, in the admin's own time zone. */
export function clockTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** What to tell the admin when an unlock step is refused (an ApiError's code and details). */
export function unlockErrorText(e: { code?: string; message?: string; details?: Record<string, unknown> } | null): string {
  const d = e?.details ?? {};
  const n = typeof d["attemptsLeft"] === "number" ? d["attemptsLeft"] : null;
  switch (e?.code) {
    case "wrong_pin":
      return n === null ? "That PIN isn't right." : `That PIN isn't right. ${plural(n, "try", "tries")} left, then it locks for 15 minutes.`;
    case "wrong_code":
      return n === null ? "That code isn't right." : `That code isn't right. ${plural(n, "try", "tries")} left for this code.`;
    case "pin_locked": {
      const at = clockTime(typeof d["lockedUntil"] === "string" ? d["lockedUntil"] : null);
      return `Too many wrong PINs. The PIN is locked${at ? ` until ${at}` : " for 15 minutes"}. The admin mailbox was told.`;
    }
    case "code_too_soon": {
      const s = typeof d["retryAfter"] === "number" ? d["retryAfter"] : 60;
      return `A code was just sent. You can ask for another in ${plural(s, "second", "seconds")}.`;
    }
    case "not_configured":
      return "Email codes aren't switched on for this site yet: the Worker needs its email settings (Resend and ADMIN_CODE_EMAIL).";
    case "session_required":
    case "session_expired":
      return "This sign-in has ended. Sign out, sign in again, then unlock.";
    default:
      return e?.message || "Something went wrong.";
  }
}

// ── Chapter state ────────────────────────────────────────────────────────────

export type ChapterState = "draft" | "scheduled" | "published" | "archived";

/** Scheduled is not a status: it is published with a future publish_at. */
export function chapterState(
  row: { status: ChapterStatus; publish_at: string | null },
  now: number = Date.now(),
): ChapterState {
  if (row.status === "archived") return "archived";
  if (row.status === "draft") return "draft";
  const t = row.publish_at ? Date.parse(row.publish_at) : NaN;
  if (Number.isFinite(t) && t > now) return "scheduled";
  return "published";
}

export const STATE_LABEL: Record<ChapterState, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};

// ── Images ───────────────────────────────────────────────────────────────────

export type AssetKind = MediaAsset["kind"];

export const ALLOWED_IMAGE_TYPES = ["image/webp", "image/jpeg", "image/png", "image/avif"] as const;

/** Same limits as the Worker (apps/edge/src/routes/admin.ts). */
export const MAX_UPLOAD_BYTES: Record<AssetKind, number> = {
  cover: 15 * 1024 * 1024,
  page: 25 * 1024 * 1024,
  artwork: 25 * 1024 * 1024,
  blog: 15 * 1024 * 1024,
};

const EXT_TYPES: Record<string, (typeof ALLOWED_IMAGE_TYPES)[number]> = {
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  avif: "image/avif",
};

/** The file's MIME type, inferred from the extension when the browser gave none. */
export function effectiveImageType(file: { name: string; type: string }): string {
  const t = file.type.trim().toLowerCase();
  if (t !== "") return t === "image/jpg" ? "image/jpeg" : t;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return EXT_TYPES[ext] ?? "";
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** null when acceptable, else a human-readable reason. */
export function validateImageFile(file: { name: string; type: string; size: number }, kind: AssetKind): string | null {
  const type = effectiveImageType(file);
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(type)) {
    return "Unsupported type. Use WebP, JPEG, PNG or AVIF.";
  }
  if (file.size <= 0) return "The file is empty.";
  const max = MAX_UPLOAD_BYTES[kind];
  if (file.size > max) return `Too large (${formatBytes(file.size)}). The limit is ${formatBytes(max)}.`;
  return null;
}

/** A two-page spread is noticeably wider than tall. */
export function detectSpread(width: number | null | undefined, height: number | null | undefined): boolean {
  if (!width || !height || width <= 0 || height <= 0) return false;
  return width > 1.2 * height;
}

// ── Money (admin-entered roadmap figures) ────────────────────────────────────

export type ParsedAmount = { ok: true; cents: number | null } | { ok: false; error: string };

/**
 * Dollars as typed by an admin ("1,250", "$99.5", "") → integer cents. Empty
 * means "no figure". Exact decimal handling (no floating point).
 */
export function parseDollarsToCents(input: string): ParsedAmount {
  const s = input.trim().replace(/^\$\s*/, "");
  if (s === "") return { ok: true, cents: null };
  if (s.startsWith("-")) return { ok: false, error: "Amounts can't be negative." };
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(s)) {
    return { ok: false, error: "Enter dollars, e.g. 1500 or 1500.50." };
  }
  const [whole = "0", frac = ""] = s.replace(/,/g, "").split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return { ok: false, error: "That amount is too large." };
  return { ok: true, cents };
}

/** Cents → editable dollars ("1500", "1500.50"); empty for null. */
export function centsToDollarsInput(cents: number | string | null | undefined): string {
  if (cents === null || cents === undefined || cents === "") return "";
  const n = Number(cents);
  if (!Number.isFinite(n)) return "";
  const whole = Math.trunc(n / 100);
  const rem = Math.abs(n % 100);
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0")}`;
}

// ── Datetimes (<input type="datetime-local"> uses the admin's local zone) ────

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO timestamp → "YYYY-MM-DDTHH:mm" in the browser's local timezone. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "YYYY-MM-DDTHH:mm[:ss]" (local) → ISO string, or null when empty/invalid. */
export function localInputToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? "0"), 0);
  if (Number.isNaN(date.getTime())) return null;
  // Reject impossible dates that Date silently rolls over (e.g. Feb 31).
  if (date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)) return null;
  return date.toISOString();
}

/** The admin's IANA timezone (e.g. "Europe/London"), for labels. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  } catch {
    return "local time";
  }
}

/** null when `value` is a valid future local datetime, else why not. */
export function scheduleError(value: string, now: number = Date.now()): string | null {
  const iso = localInputToIso(value);
  if (!iso) return "Pick a release date and time.";
  if (Date.parse(iso) <= now) return "The release time must be in the future (or use Publish now).";
  return null;
}

// ── URLs / email ─────────────────────────────────────────────────────────────

export function isHttpsUrl(s: string, max = 500): boolean {
  if (!/^https:\/\//.test(s) || s.length > max) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && u.hostname.length > 0;
  } catch {
    return false;
  }
}

export function isValidEmail(s: string): boolean {
  return s.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

// ── Arrays / async ───────────────────────────────────────────────────────────

/** Copy of `list` with the item at `from` moved to index `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item as T);
  return out;
}

export function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Runs `worker` over `items` with at most `limit` in flight. Never rejects. */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        await worker(items[i] as T, i);
      } catch {
        /* the worker records its own failure */
      }
    }
  });
  await Promise.all(lanes);
}

// ── Chapter form ─────────────────────────────────────────────────────────────

export interface ChapterForm {
  number: string;
  title: string;
  slug: string;
  summary: string;
  synopsis: string;
  volume_id: string;
  arc_id: string;
  cover_asset_id: string | null;
  access_level: AccessLevel;
  preview_pages: string;
  free_from: string;
  mature: boolean;
  content_warning: string;
  reading_direction: "" | ReadingDirection;
  view_mode: "" | ViewMode;
  amazon_url: string;
  featured: boolean;
  announce: boolean;
}

/** Columns the editor writes (status/publish_at are set by the publishing actions). */
export interface ChapterPayload {
  number: number;
  title: string;
  slug: string;
  summary: string | null;
  synopsis: string | null;
  volume_id: string | null;
  arc_id: string | null;
  cover_asset_id: string | null;
  access_level: AccessLevel;
  preview_pages: number;
  free_from: string | null;
  mature: boolean;
  content_warning: string | null;
  reading_direction: ReadingDirection | null;
  view_mode: ViewMode | null;
  amazon_url: string | null;
  featured: boolean;
  announce: boolean;
}

export type ChapterFormErrors = Partial<Record<keyof ChapterForm, string>>;

export function emptyChapterForm(): ChapterForm {
  return {
    number: "",
    title: "",
    slug: "",
    summary: "",
    synopsis: "",
    volume_id: "",
    arc_id: "",
    cover_asset_id: null,
    // Fail closed, like the DB default.
    access_level: "premium",
    preview_pages: "3",
    free_from: "",
    mature: false,
    content_warning: "",
    reading_direction: "",
    view_mode: "",
    amazon_url: "",
    featured: false,
    announce: true,
  };
}

export function chapterRowToForm(row: ChapterRow): ChapterForm {
  return {
    number: normalizeChapterNumber(row.number),
    title: row.title,
    slug: row.slug,
    summary: row.summary ?? "",
    synopsis: row.synopsis ?? "",
    volume_id: row.volume_id ?? "",
    arc_id: row.arc_id ?? "",
    cover_asset_id: row.cover_asset_id,
    access_level: row.access_level,
    preview_pages: String(row.preview_pages),
    free_from: isoToLocalInput(row.free_from),
    mature: row.mature,
    content_warning: row.content_warning ?? "",
    reading_direction: row.reading_direction ?? "",
    view_mode: row.view_mode ?? "",
    amazon_url: row.amazon_url ?? "",
    featured: row.featured,
    announce: row.announce,
  };
}

export const CHAPTER_LIMITS = {
  title: 160,
  slug: 120,
  summary: 300,
  synopsis: 4000,
  contentWarning: 300,
  amazonUrl: 500,
} as const;

export function validateChapterForm(
  f: ChapterForm,
): { ok: true; payload: ChapterPayload } | { ok: false; errors: ChapterFormErrors } {
  const errors: ChapterFormErrors = {};
  const num = f.number.trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(num)) {
    errors.number = "Use a number 0 or above with up to 2 decimals (e.g. 3 or 3.5).";
  }
  const title = f.title.trim();
  if (charLen(title) < 1) errors.title = "A title is required.";
  else if (charLen(title) > CHAPTER_LIMITS.title) errors.title = `At most ${CHAPTER_LIMITS.title} characters.`;
  const slug = f.slug.trim();
  if (!isValidSlug(slug, CHAPTER_LIMITS.slug)) {
    errors.slug = "Lowercase letters, numbers and single hyphens only (max 120).";
  }
  if (charLen(f.summary.trim()) > CHAPTER_LIMITS.summary) errors.summary = `At most ${CHAPTER_LIMITS.summary} characters.`;
  if (charLen(f.synopsis.trim()) > CHAPTER_LIMITS.synopsis) errors.synopsis = `At most ${CHAPTER_LIMITS.synopsis} characters.`;
  if (charLen(f.content_warning.trim()) > CHAPTER_LIMITS.contentWarning) {
    errors.content_warning = `At most ${CHAPTER_LIMITS.contentWarning} characters.`;
  }
  const pp = f.preview_pages.trim();
  if (!/^\d{1,3}$/.test(pp) || Number(pp) > 100) errors.preview_pages = "A whole number from 0 to 100.";
  let freeFrom: string | null = null;
  if (f.free_from.trim() !== "") {
    freeFrom = localInputToIso(f.free_from);
    if (!freeFrom) errors.free_from = "Enter a valid date and time, or leave empty.";
  }
  const amazon = f.amazon_url.trim();
  if (amazon !== "" && !isHttpsUrl(amazon, CHAPTER_LIMITS.amazonUrl)) {
    errors.amazon_url = "Use a full https:// link (max 500 characters).";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      number: Number(num),
      title,
      slug,
      summary: textOrNull(f.summary),
      synopsis: textOrNull(f.synopsis),
      volume_id: f.volume_id || null,
      arc_id: f.arc_id || null,
      cover_asset_id: f.cover_asset_id,
      access_level: f.access_level,
      preview_pages: Number(pp),
      free_from: freeFrom,
      mature: f.mature,
      content_warning: textOrNull(f.content_warning),
      reading_direction: f.reading_direction || null,
      view_mode: f.view_mode || null,
      amazon_url: amazon === "" ? null : amazon,
      featured: f.featured,
      announce: f.announce,
    },
  };
}

// ── Volumes / arcs ───────────────────────────────────────────────────────────

export interface VolumeForm {
  number: string;
  title: string;
  synopsis: string;
  cover_asset_id: string | null;
  amazon_url: string;
}

export interface VolumePayload {
  number: number;
  title: string | null;
  synopsis: string | null;
  cover_asset_id: string | null;
  amazon_url: string | null;
}

type Result<P, F> = { ok: true; payload: P } | { ok: false; errors: Partial<Record<keyof F, string>> };

const INT_MAX = 2147483647;

export function validateVolumeForm(f: VolumeForm): Result<VolumePayload, VolumeForm> {
  const errors: Partial<Record<keyof VolumeForm, string>> = {};
  const n = f.number.trim();
  if (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > INT_MAX) errors.number = "A whole number, 1 or more.";
  if (charLen(f.title.trim()) > 160) errors.title = "At most 160 characters.";
  if (charLen(f.synopsis.trim()) > 4000) errors.synopsis = "At most 4000 characters.";
  const url = f.amazon_url.trim();
  if (url !== "" && !isHttpsUrl(url, 500)) errors.amazon_url = "Use a full https:// link (max 500 characters).";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      number: Number(n),
      title: textOrNull(f.title),
      synopsis: textOrNull(f.synopsis),
      cover_asset_id: f.cover_asset_id,
      amazon_url: url === "" ? null : url,
    },
  };
}

export interface ArcForm {
  slug: string;
  title: string;
  description: string;
  sort: string;
}

export interface ArcPayload {
  slug: string;
  title: string;
  description: string | null;
  sort: number;
}

/** Optional integer field ("" → 0). */
function parseSort(s: string): number | null {
  const t = s.trim();
  if (t === "") return 0;
  if (!/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return Math.abs(n) <= INT_MAX ? n : null;
}

export function validateArcForm(f: ArcForm): Result<ArcPayload, ArcForm> {
  const errors: Partial<Record<keyof ArcForm, string>> = {};
  const slug = f.slug.trim();
  if (!isValidSlug(slug, 80)) errors.slug = "Lowercase letters, numbers and single hyphens only (max 80).";
  const title = f.title.trim();
  if (charLen(title) < 1) errors.title = "A title is required.";
  else if (charLen(title) > 160) errors.title = "At most 160 characters.";
  if (charLen(f.description.trim()) > 4000) errors.description = "At most 4000 characters.";
  const sort = parseSort(f.sort);
  if (sort === null) errors.sort = "A whole number.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, payload: { slug, title, description: textOrNull(f.description), sort: sort ?? 0 } };
}

// ── Complimentary access grants ──────────────────────────────────────────────

export function validateGrant(
  reason: string,
  endsAtLocal: string,
  now: number = Date.now(),
): { ok: true; reason: string; ends_at: string | null } | { ok: false; error: string } {
  const r = reason.trim();
  if (charLen(r) < 1 || charLen(r) > 200) return { ok: false, error: "Give a reason (1–200 characters)." };
  if (endsAtLocal.trim() === "") return { ok: true, reason: r, ends_at: null };
  const iso = localInputToIso(endsAtLocal);
  if (!iso) return { ok: false, error: "Enter a valid end date, or leave it empty for no end." };
  if (Date.parse(iso) <= now) return { ok: false, error: "The end date must be in the future." };
  return { ok: true, reason: r, ends_at: iso };
}

export const GRANT_KINDS: ReadonlyArray<{ kind: GrantKind; label: string; hint: string }> = [
  { kind: "complimentary", label: "Complimentary", hint: "Contributors, press, friends of the project." },
  { kind: "founding_member", label: "Founding member", hint: "Kickstarter backers and Founder List perks; often no end date." },
  { kind: "gift", label: "Gift", hint: "A subscription someone gave; set the end date." },
  { kind: "substack_migration", label: "Substack subscriber", hint: "Time already paid for on Substack; always set the end date." },
];

export const grantKindLabel = (kind: string): string => GRANT_KINDS.find((k) => k.kind === kind)?.label ?? kind;

export function validateEmailGrant(
  email: string,
  kind: GrantKind,
  reason: string,
  endsAtLocal: string,
  now: number = Date.now(),
): { ok: true; email: string; reason: string; ends_at: string | null } | { ok: false; error: string } {
  const e = email.trim().toLowerCase();
  if (!isValidEmail(e)) return { ok: false, error: "Enter a valid email address." };
  const v = validateGrant(reason, endsAtLocal, now);
  if (!v.ok) return v;
  if (kind === "substack_migration" && v.ends_at === null) {
    return { ok: false, error: "Substack subscribers need an end date: the day their paid Substack time runs out." };
  }
  return { ok: true, email: e, reason: v.reason, ends_at: v.ends_at };
}

/** Splits CSV text into rows of fields (RFC 4180 quoting, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

// Header names are compared after lower-casing and treating _ - and spaces alike.
const EMAIL_COLUMNS = ["email", "email address", "e mail", "subscriber email"];
const END_COLUMNS = [
  "ends at", "end", "end date", "expiry", "expiry date", "expires", "expires at", "expiration", "expiration date",
  "paid until", "paid through", "current period end", "subscription expires at", "subscription end date",
];
const REFERENCE_COLUMNS = ["reference", "id", "subscriber id"];
const headerKey = (h: string) => h.trim().toLowerCase().replace(/[_\-\s]+/g, " ");

export interface GrantImportRow {
  email: string;
  ends_at: string | null;
  reference: string | null;
}

/**
 * Reads a grant list (a Substack export prepared as CSV, a backer list…): a
 * header row with an email column and, optionally, an end-date column and a
 * reference column. A bare date means the end of that day (UTC). Rows with
 * problems are reported, never guessed at.
 */
export function parseGrantCsv(
  text: string,
  opts: { requireEnd: boolean; now?: number; maxRows?: number },
): { rows: GrantImportRow[]; problems: Array<{ line: number; error: string }> } {
  const now = opts.now ?? Date.now();
  const max = opts.maxRows ?? 5000;
  const table = parseCsv(text);
  const problems: Array<{ line: number; error: string }> = [];
  if (table.length === 0) return { rows: [], problems: [{ line: 1, error: "The file is empty." }] };
  const header = table[0]!.map(headerKey);
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const emailCol = col(EMAIL_COLUMNS);
  const endCol = col(END_COLUMNS);
  const refCol = col(REFERENCE_COLUMNS);
  if (emailCol < 0) return { rows: [], problems: [{ line: 1, error: "No email column (name it “email”)." }] };
  if (opts.requireEnd && endCol < 0) {
    return { rows: [], problems: [{ line: 1, error: "No end-date column (name it “ends_at”)." }] };
  }
  const rows: GrantImportRow[] = [];
  const seen = new Set<string>();
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const email = (cells[emailCol] ?? "").trim().toLowerCase();
    if (!isValidEmail(email)) { problems.push({ line, error: "invalid email" }); return; }
    const rawEnd = endCol >= 0 ? (cells[endCol] ?? "").trim() : "";
    let ends_at: string | null = null;
    if (rawEnd !== "") {
      const t = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd) ? Date.parse(`${rawEnd}T23:59:59Z`) : Date.parse(rawEnd);
      if (Number.isNaN(t)) { problems.push({ line, error: `unreadable end date “${rawEnd}”` }); return; }
      if (t <= now) { problems.push({ line, error: "end date has passed" }); return; }
      ends_at = new Date(t).toISOString();
    } else if (opts.requireEnd) { problems.push({ line, error: "missing end date" }); return; }
    const reference = refCol >= 0 ? (cells[refCol] ?? "").trim() || null : null;
    const key = reference ?? email;
    if (seen.has(key)) { problems.push({ line, error: "duplicate of an earlier row" }); return; }
    seen.add(key);
    rows.push({ email, ends_at, reference });
  });
  if (rows.length > max) {
    return { rows: [], problems: [{ line: 1, error: `Too many rows (${rows.length}); import at most ${max} at a time.` }] };
  }
  return { rows, problems };
}

/** Is a grant row in force right now? (mirrors has_premium_access) */
export function grantActive(
  g: { revoked_at: string | null; starts_at: string; ends_at: string | null },
  now: number = Date.now(),
): boolean {
  return g.revoked_at === null && Date.parse(g.starts_at) <= now && (g.ends_at === null || Date.parse(g.ends_at) > now);
}

// ── Roadmap ──────────────────────────────────────────────────────────────────

export interface RoadmapForm {
  category: keyof typeof ROADMAP_CATEGORY_LABEL;
  title: string;
  body: string;
  status: keyof typeof ROADMAP_STATUS_LABEL;
  goal: string;
  current: string;
  amount_note: string;
  image_asset_id: string | null;
  sort: string;
  published: boolean;
}

export interface RoadmapPayload {
  category: RoadmapForm["category"];
  title: string;
  body: string | null;
  status: RoadmapForm["status"];
  goal_amount_cents: number | null;
  current_amount_cents: number | null;
  amount_note: string | null;
  image_asset_id: string | null;
  sort: number;
  published: boolean;
}

export function validateRoadmapForm(f: RoadmapForm): Result<RoadmapPayload, RoadmapForm> {
  const errors: Partial<Record<keyof RoadmapForm, string>> = {};
  const title = f.title.trim();
  if (charLen(title) < 1) errors.title = "A title is required.";
  else if (charLen(title) > 160) errors.title = "At most 160 characters.";
  if (charLen(f.body.trim()) > 8000) errors.body = "At most 8000 characters.";
  if (charLen(f.amount_note.trim()) > 300) errors.amount_note = "At most 300 characters.";
  const goal = parseDollarsToCents(f.goal);
  if (!goal.ok) errors.goal = goal.error;
  else if (goal.cents !== null && goal.cents <= 0) errors.goal = "A goal must be more than $0 (or leave it empty).";
  const current = parseDollarsToCents(f.current);
  if (!current.ok) errors.current = current.error;
  const sort = parseSort(f.sort);
  if (sort === null) errors.sort = "A whole number.";
  if (Object.keys(errors).length > 0 || !goal.ok || !current.ok) return { ok: false, errors };
  return {
    ok: true,
    payload: {
      category: f.category,
      title,
      body: textOrNull(f.body),
      status: f.status,
      goal_amount_cents: goal.cents,
      current_amount_cents: current.cents,
      amount_note: textOrNull(f.amount_note),
      image_asset_id: f.image_asset_id,
      sort: sort ?? 0,
      published: f.published,
    },
  };
}

export const ROADMAP_CATEGORY_LABEL = {
  artist_hiring: "Artist hiring",
  funding_milestone: "Funding milestone",
  commissioned_art: "Commissioned art",
  production_update: "Production update",
  manga: "Manga",
  rpg: "RPG",
} as const;

export const ROADMAP_STATUS_LABEL = {
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
} as const;

// ── Metrics ──────────────────────────────────────────────────────────────────

/** A finite number from a jsonb value, else null (rendered as "—"). */
export function metricNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** Entries of a jsonb object of numbers, dropping anything non-numeric. */
export function metricEntries(v: unknown): Array<[string, number]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  const out: Array<[string, number]> = [];
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    const n = metricNumber(raw);
    if (n !== null) out.push([k, n]);
  }
  return out;
}

/** [from, to) ISO bounds for "the last N days" ending now. */
export function rangeForDays(days: number, now: number = Date.now()): { from: string; to: string } {
  return { from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now).toISOString() };
}

/** premium_countries list editor: two-letter codes, upper-cased, deduped, sorted. */
export function parseCountryCodes(text: string): { codes: string[]; bad: string[] } {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter((s) => s !== "");
  const bad = parts.filter((s) => !/^[A-Z]{2}$/.test(s));
  const codes = [...new Set(parts.filter((s) => /^[A-Z]{2}$/.test(s)))].sort();
  return { codes, bad };
}

/** numerator / denominator as a percentage with one decimal; null when undefined (no denominator). */
export function ratePercent(numerator: unknown, denominator: unknown): string | null {
  const n = metricNumber(numerator);
  const d = metricNumber(denominator);
  if (n === null || d === null || d <= 0) return null;
  return `${(Math.round((n / d) * 1000) / 10).toFixed(1)}%`;
}

/** Per-currency arithmetic on jsonb money maps: sum of `plus` minus each of `minus`. */
export function moneyCombine(plus: unknown[], minus: unknown[] = []): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of plus) for (const [cur, v] of metricEntries(m)) out[cur] = (out[cur] ?? 0) + v;
  for (const m of minus) for (const [cur, v] of metricEntries(m)) out[cur] = (out[cur] ?? 0) - v;
  return out;
}

/** Money map scaled by a whole factor (ARR = MRR x 12). */
export function moneyScale(v: unknown, factor: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [cur, n] of metricEntries(v)) out[cur] = Math.round(n * factor);
  return out;
}


/**
 * The Subscribers list's note under a subscription's status. Stripe marks a subscription that won't renew either
 * way: cancel_at_period_end, or (the billing portal, API 2026-11-18) cancel_at, which can also be earlier than the
 * period end. cancel_at is absent until supabase/proposed/production/admin_find_users_cancel_at.sql is applied;
 * then this falls back to cancel_at_period_end, as before.
 */
export function subscriptionEndNote(s: {
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  cancel_at?: string | null;
}): { label: "Ends" | "Period ends"; at: string | null } {
  if (s.cancel_at) return { label: "Ends", at: s.cancel_at };
  return { label: s.cancel_at_period_end ? "Ends" : "Period ends", at: s.current_period_end };
}
