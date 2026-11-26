/**
 * The account pages' Supabase reads/writes. Everything goes through RLS with
 * the reader's own session; queries still filter by user_id explicitly because
 * several select policies also admit admins (`… or is_admin()`), and an admin's
 * account page must show only their own rows.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { ReaderAccountRow } from "../types";

/** reader_accounts columns `authenticated` may insert/update (see the migration's column grants). */
export type ReaderAccountPatch = Partial<
  Pick<
    ReaderAccountRow,
    "display_name" | "view_mode" | "reading_direction" | "notify_new_chapters" | "notify_news"
  >
>;

export type ReaderPrefs = Pick<
  ReaderAccountRow,
  "display_name" | "view_mode" | "reading_direction" | "notify_new_chapters" | "notify_news"
>;

export const DEFAULT_PREFS: ReaderPrefs = {
  display_name: null,
  view_mode: "auto",
  reading_direction: "auto",
  notify_new_chapters: false,
  notify_news: false,
};

function client() {
  const c = getSupabaseClient();
  if (!c) throw new Error("Accounts aren't available in this build.");
  return c;
}

export async function loadReaderPrefs(userId: string): Promise<ReaderPrefs> {
  const { data, error } = await client()
    .from("reader_accounts")
    .select("display_name,view_mode,reading_direction,notify_new_chapters,notify_news")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Couldn't load your preferences.");
  return { ...DEFAULT_PREFS, ...((data as Partial<ReaderPrefs> | null) ?? {}) };
}

/**
 * Creates or updates the reader's own reader_accounts row. Update first, then
 * insert if there was no row. A plain upsert would also try to UPDATE user_id,
 * which `authenticated` has no column grant for; the insert omits user_id so
 * its default (auth.uid()) applies and RLS checks it.
 */
export async function saveReaderAccount(userId: string, patch: ReaderAccountPatch): Promise<void> {
  const c = client();
  const updated = await c.from("reader_accounts").update(patch).eq("user_id", userId).select("user_id");
  if (updated.error) throw new Error("Couldn't save your changes.");
  if (Array.isArray(updated.data) && updated.data.length > 0) return;
  const inserted = await c.from("reader_accounts").insert(patch);
  if (!inserted.error) return;
  // Lost a race with another insert (e.g. email verification): update instead.
  if (inserted.error.code === "23505") {
    const retry = await c.from("reader_accounts").update(patch).eq("user_id", userId);
    if (!retry.error) return;
  }
  throw new Error("Couldn't save your changes.");
}

export interface ChapterRef {
  id: string;
  slug: string;
  title: string;
  number: number | string;
  page_count: number;
}

async function chaptersById(ids: string[]): Promise<Map<string, ChapterRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  // RLS returns released chapters only, so archived/unreleased ones drop out.
  const { data, error } = await client()
    .from("manga_chapters")
    .select("id,slug,title,number,page_count")
    .in("id", unique);
  if (error) throw new Error("Couldn't load chapters.");
  return new Map(((data as ChapterRef[] | null) ?? []).map((c) => [c.id, c]));
}

export interface ProgressItem {
  chapter: ChapterRef;
  lastPage: number;
  maxPage: number;
  completedAt: string | null;
  updatedAt: string;
}

export async function loadRecentProgress(userId: string, limit = 8): Promise<ProgressItem[]> {
  const { data, error } = await client()
    .from("manga_reading_progress")
    .select("chapter_id,last_page,max_page,completed_at,updated_at")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Couldn't load your reading history.");
  const rows =
    (data as Array<{
      chapter_id: string;
      last_page: number;
      max_page: number;
      completed_at: string | null;
      updated_at: string;
    }> | null) ?? [];
  const chapters = await chaptersById(rows.map((r) => r.chapter_id));
  const out: ProgressItem[] = [];
  for (const r of rows) {
    const chapter = chapters.get(r.chapter_id);
    if (!chapter) continue;
    out.push({
      chapter,
      lastPage: r.last_page,
      maxPage: r.max_page,
      completedAt: r.completed_at,
      updatedAt: r.updated_at,
    });
  }
  return out;
}

export interface BookmarkItem {
  id: string;
  chapter: ChapterRef;
  page: number;
  note: string | null;
  createdAt: string;
}

export async function loadBookmarks(userId: string, limit = 50): Promise<BookmarkItem[]> {
  const { data, error } = await client()
    .from("manga_bookmarks")
    .select("id,chapter_id,page,note,created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Couldn't load your bookmarks.");
  const rows =
    (data as Array<{ id: string; chapter_id: string; page: number; note: string | null; created_at: string }> | null) ??
    [];
  const chapters = await chaptersById(rows.map((r) => r.chapter_id));
  const out: BookmarkItem[] = [];
  for (const r of rows) {
    const chapter = chapters.get(r.chapter_id);
    if (!chapter) continue;
    out.push({ id: r.id, chapter, page: r.page, note: r.note, createdAt: r.created_at });
  }
  return out;
}

export async function deleteBookmark(userId: string, id: string): Promise<void> {
  const { error } = await client().from("manga_bookmarks").delete().eq("id", id).eq("user_id", userId);
  if (error) throw new Error("Couldn't remove that bookmark.");
}

export interface InvoiceRow {
  stripe_invoice_id: string;
  status: string | null;
  currency: string;
  total: number;
  amount_paid: number;
  paid_at: string | null;
  period_start: string | null;
  period_end: string | null;
  hosted_invoice_url: string | null;
  stripe_created_at: string | null;
}

/** The reader's own invoices (billing_invoices_select allows user_id = auth.uid()). */
export async function loadInvoices(userId: string, livemode: boolean, limit = 12): Promise<InvoiceRow[]> {
  const { data, error } = await client()
    .from("billing_invoices")
    .select(
      "stripe_invoice_id,status,currency,total,amount_paid,paid_at,period_start,period_end,hosted_invoice_url,stripe_created_at",
    )
    .eq("user_id", userId)
    .eq("livemode", livemode)
    .order("stripe_created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Invoices unavailable.");
  return (data as InvoiceRow[] | null) ?? [];
}

/** my_admin_status(): only ever describes the caller. */
export async function loadIsAdminAccount(): Promise<boolean> {
  const c = getSupabaseClient();
  if (!c) return false;
  const { data, error } = await c.rpc("my_admin_status");
  if (error || !data || typeof data !== "object") return false;
  return (data as { is_admin_account?: unknown }).is_admin_account === true;
}
