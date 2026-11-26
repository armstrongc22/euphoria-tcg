/**
 * Reader state persistence.
 *
 * Signed in: the reader's OWN rows through Supabase (anon key + their session,
 * under RLS: reader_accounts / manga_reading_progress / manga_bookmarks are
 * own-row only). Only the reader_accounts columns `authenticated` may write are
 * ever sent (view_mode, reading_direction, mature_ack_at; user_id on insert).
 *
 * Anonymous: localStorage. Every storage access is wrapped: private mode,
 * blocked site data or quota errors must never break reading.
 *
 * None of this affects access: page URLs only ever come from the manifest.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReaderAccountRow } from "../types";
import {
  mergeLocalProgress,
  parseDirection,
  parseViewMode,
  type LocalProgressEntry,
  type PrefLayer,
  type ProgressPayload,
} from "./readerLogic";

// ── localStorage ────────────────────────────────────────────────────────────

const PREFS_KEY = "eu.reader.prefs";
const MATURE_KEY = "eu.reader.matureAck";
const PROGRESS_KEY = "eu.reader.progress";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readLocal(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    storage()?.setItem(key, value);
  } catch {
    /* storage is best-effort */
  }
}

function readJson<T>(key: string): T | null {
  const raw = readLocal(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function localPrefs(): PrefLayer | null {
  const v = readJson<Record<string, unknown>>(PREFS_KEY);
  if (!v || typeof v !== "object") return null;
  return { mode: parseViewMode(v["mode"]), direction: parseDirection(v["direction"]) };
}

export function saveLocalPrefs(patch: PrefLayer): void {
  const next: PrefLayer = { ...(localPrefs() ?? {}) };
  if (patch.mode) next.mode = patch.mode;
  if (patch.direction) next.direction = patch.direction;
  writeLocal(PREFS_KEY, JSON.stringify(next));
}

export function localMatureAck(): boolean {
  return readLocal(MATURE_KEY) !== null;
}

export function saveLocalMatureAck(at: string): void {
  writeLocal(MATURE_KEY, at);
}

function localProgressMap(): Record<string, LocalProgressEntry> {
  const v = readJson<Record<string, LocalProgressEntry>>(PROGRESS_KEY);
  return v && typeof v === "object" ? v : {};
}

export function localProgress(chapterId: string): LocalProgressEntry | null {
  const e = localProgressMap()[chapterId];
  if (!e || typeof e.lastPage !== "number") return null;
  return e;
}

export function saveLocalProgress(p: ProgressPayload): void {
  const prev = localProgress(p.chapter_id);
  const entry: LocalProgressEntry = {
    lastPage: p.last_page,
    maxPage: p.max_page,
    completedAt: p.completed_at ?? prev?.completedAt ?? null,
    updatedAt: p.updated_at,
  };
  writeLocal(PROGRESS_KEY, JSON.stringify(mergeLocalProgress(localProgressMap(), p.chapter_id, entry)));
}

// ── Supabase (signed in) ────────────────────────────────────────────────────

export class ReaderDbError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ReaderDbError";
  }
}

function db(): SupabaseClient {
  const c = getSupabaseClient();
  if (!c) throw new ReaderDbError("not_configured", "Accounts aren't available in this build.");
  return c;
}

function fail(e: { code?: string; message?: string } | null): never {
  throw new ReaderDbError(e?.code ?? "error", e?.message || "Couldn't save. Please try again.");
}

export type AccountPrefs = Pick<ReaderAccountRow, "view_mode" | "reading_direction" | "mature_ack_at">;

export async function loadAccount(userId: string): Promise<AccountPrefs | null> {
  const { data, error } = await db()
    .from("reader_accounts")
    .select("view_mode,reading_direction,mature_ack_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) fail(error);
  return (data as AccountPrefs | null) ?? null;
}

/** Writable reader_accounts columns (see the column grants in the migration). */
export type AccountPatch = Partial<Pick<ReaderAccountRow, "view_mode" | "reading_direction" | "mature_ack_at">>;

/**
 * Update-then-insert rather than upsert: an upsert's ON CONFLICT clause would
 * also SET user_id, which `authenticated` has no UPDATE grant for.
 */
export async function saveAccount(userId: string, patch: AccountPatch): Promise<void> {
  const c = db();
  const upd = await c.from("reader_accounts").update(patch).eq("user_id", userId).select("user_id");
  if (upd.error) fail(upd.error);
  if (Array.isArray(upd.data) && upd.data.length > 0) return;
  const ins = await c.from("reader_accounts").insert({ user_id: userId, ...patch });
  if (!ins.error) return;
  if (ins.error.code === "23505") {
    // Created concurrently (another tab, or the verification flow): update it.
    const retry = await c.from("reader_accounts").update(patch).eq("user_id", userId);
    if (retry.error) fail(retry.error);
    return;
  }
  fail(ins.error);
}

export interface ProgressRow {
  chapter_id: string;
  last_page: number;
  max_page: number;
  completed_at: string | null;
}

export async function loadProgress(userId: string, chapterId: string): Promise<ProgressRow | null> {
  const { data, error } = await db()
    .from("manga_reading_progress")
    .select("chapter_id,last_page,max_page,completed_at")
    .eq("user_id", userId)
    .eq("chapter_id", chapterId)
    .maybeSingle();
  if (error) fail(error);
  return (data as ProgressRow | null) ?? null;
}

export async function saveProgress(userId: string, p: ProgressPayload): Promise<void> {
  const { error } = await db()
    .from("manga_reading_progress")
    .upsert({ user_id: userId, ...p }, { onConflict: "user_id,chapter_id" });
  if (error) fail(error);
}

export interface Bookmark {
  id: string;
  page: number;
  note: string | null;
  created_at: string;
}

export async function listBookmarks(userId: string, chapterId: string): Promise<Bookmark[]> {
  const { data, error } = await db()
    .from("manga_bookmarks")
    .select("id,page,note,created_at")
    .eq("user_id", userId)
    .eq("chapter_id", chapterId)
    .order("page", { ascending: true });
  if (error) fail(error);
  return (data as Bookmark[] | null) ?? [];
}

export async function addBookmark(userId: string, chapterId: string, page: number): Promise<Bookmark | null> {
  const { data, error } = await db()
    .from("manga_bookmarks")
    .insert({ user_id: userId, chapter_id: chapterId, page })
    .select("id,page,note,created_at")
    .single();
  if (error) {
    if (error.code === "23505") return null; // already bookmarked (another tab)
    fail(error);
  }
  return data as Bookmark;
}

export async function removeBookmark(userId: string, id: string): Promise<void> {
  const { error } = await db().from("manga_bookmarks").delete().eq("user_id", userId).eq("id", id);
  if (error) fail(error);
}
