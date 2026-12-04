/**
 * Database access for the publishing dashboard. Everything goes through the
 * reader's own Supabase session under RLS: the admin policies (is_admin(),
 * which requires an app_admins row AND a session unlocked by the PIN and an
 * emailed code) decide what
 * succeeds. Nothing here grants or assumes privileges.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError, api } from "../api";

export const SERIES_SLUG = "euphoria";

export class AdminDbError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AdminDbError";
  }
}

interface PgErrorLike {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

export function db(): SupabaseClient {
  const c = getSupabaseClient();
  if (!c) throw new AdminDbError("not_configured", "Accounts aren't available in this build.");
  return c;
}

/** Turns a PostgREST/Postgres error into copy an admin can act on. */
export function friendlyDbError(e: PgErrorLike | null | undefined): AdminDbError {
  const code = e?.code ?? "error";
  const msg = e?.message ?? "";
  const all = `${msg} ${e?.details ?? ""}`;
  if (code === "42501" || /row-level security|not authorized|permission denied/i.test(msg)) {
    return new AdminDbError(
      code,
      "Permission denied. Your admin unlock may have ended: reload the page and unlock again with your PIN and an emailed code.",
    );
  }
  if (code === "PGRST116") {
    return new AdminDbError(code, "Nothing was saved: the item no longer exists or your session lost admin access.");
  }
  if (code === "23505") {
    if (/manga_chapters_number_unique/.test(all)) {
      return new AdminDbError(code, "Another chapter that isn't archived already uses this number.");
    }
    if (/manga_chapters_slug/.test(all)) return new AdminDbError(code, "Another chapter already uses this slug.");
    if (/manga_volumes/.test(all)) return new AdminDbError(code, "A volume with this number already exists.");
    if (/manga_arcs/.test(all)) return new AdminDbError(code, "An arc with this slug already exists.");
    return new AdminDbError(code, "That value is already in use.");
  }
  if (code === "23514") {
    if (/publish_at_required/.test(all)) {
      return new AdminDbError(code, "A published chapter needs a release date and time.");
    }
    if (/access_grants_window/.test(all)) return new AdminDbError(code, "The end date must be after the start.");
    return new AdminDbError(code, `The database rejected a value (${msg}).`);
  }
  if (code === "23503") return new AdminDbError(code, "This item is still referenced by something else.");
  return new AdminDbError(code, msg || "Something went wrong.");
}

/** Resolves a supabase-js query, throwing a friendly AdminDbError on failure. */
export async function run<T>(q: PromiseLike<{ data: unknown; error: PgErrorLike | null }>): Promise<T> {
  let res: { data: unknown; error: PgErrorLike | null };
  try {
    res = await q;
  } catch (e) {
    throw new AdminDbError("network", e instanceof Error && e.message ? e.message : "Network error.");
  }
  if (res.error) throw friendlyDbError(res.error);
  return res.data as T;
}

export function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  return run<T>(db().rpc(fn, args));
}

export function errorText(e: unknown): string {
  if (e instanceof AdminDbError || e instanceof ApiError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong.";
}

// ── Series ───────────────────────────────────────────────────────────────────

export interface SeriesRow {
  id: string;
  slug: string;
  title: string;
  default_reading_direction: "rtl" | "ltr";
  default_view_mode: "vertical" | "paged";
}

let seriesCache: Promise<SeriesRow> | null = null;

/** The `euphoria` series (seeded by the migration). */
export function loadSeries(): Promise<SeriesRow> {
  if (seriesCache) return seriesCache;
  const p = (async () => {
    const row = await run<SeriesRow | null>(
      db()
        .from("manga_series")
        .select("id,slug,title,default_reading_direction,default_view_mode")
        .eq("slug", SERIES_SLUG)
        .maybeSingle(),
    );
    if (!row) throw new AdminDbError("no_series", `The "${SERIES_SLUG}" series is missing from the database.`);
    return row;
  })();
  seriesCache = p;
  p.catch(() => {
    seriesCache = null;
  });
  return p;
}

// ── Media cleanup ────────────────────────────────────────────────────────────

/**
 * Deletes an asset through the Worker, treating "still in use" (409) and
 * "already gone" (404) as fine. Returns a message when something else failed.
 */
export async function deleteAssetQuietly(assetId: string): Promise<string | null> {
  try {
    await api.deleteAsset(assetId);
    return null;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 404)) return null;
    return errorText(e);
  }
}

/**
 * Removes a replaced cover/artwork only when nothing else points at it
 * (a chapter, volume, roadmap item, page, or a blog post's cover or body
 * image). Best-effort: if any check fails, the image is left alone.
 */
export async function deleteAssetIfUnreferenced(assetId: string | null | undefined): Promise<void> {
  if (!assetId) return;
  try {
    const c = db();
    const checks = await Promise.all([
      run<unknown[]>(c.from("manga_chapters").select("id").eq("cover_asset_id", assetId).limit(1)),
      run<unknown[]>(c.from("manga_volumes").select("id").eq("cover_asset_id", assetId).limit(1)),
      run<unknown[]>(c.from("roadmap_items").select("id").eq("image_asset_id", assetId).limit(1)),
      run<unknown[]>(c.from("manga_chapter_pages").select("id").eq("asset_id", assetId).limit(1)),
      run<unknown[]>(c.from("blog_posts").select("id").eq("cover_asset_id", assetId).limit(1)),
      // jsonb containment: any body block {"asset": "<id>"}.
      run<unknown[]>(c.from("blog_posts").select("id").contains("blocks", JSON.stringify([{ asset: assetId }])).limit(1)),
    ]);
    if (checks.some((rows) => rows.length > 0)) return;
    await deleteAssetQuietly(assetId);
  } catch {
    /* leaving an unused image behind is harmless */
  }
}
