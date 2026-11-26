/**
 * Catalogue reads through the reader's own Supabase session (anon key + RLS).
 * manga_chapters RLS returns released rows to the public and EVERYTHING to
 * admins, so callers filter with isReleasedRow() for public views.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ArcRow, ChapterRow, UpcomingChapter, VolumeRow } from "../types";
import type { ProgressLike } from "./catalogueLogic";

export class CatalogueError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CatalogueError";
  }
}

function db(): SupabaseClient {
  const c = getSupabaseClient();
  if (!c) throw new CatalogueError("not_configured", "The chapter list isn't available in this build.");
  return c;
}

function fail(e: { code?: string; message?: string }): never {
  throw new CatalogueError(e.code ?? "error", "Couldn't load chapters. Please try again.");
}

const CHAPTER_COLS =
  "id,series_id,volume_id,arc_id,number,slug,title,summary,synopsis,cover_asset_id,status,publish_at," +
  "access_level,free_from,preview_pages,mature,content_warning,reading_direction,view_mode,amazon_url," +
  "featured,announce,page_count,created_at,updated_at";

export interface Catalogue {
  chapters: ChapterRow[];
  volumes: VolumeRow[];
  arcs: ArcRow[];
}

export async function loadCatalogue(): Promise<Catalogue> {
  const c = db();
  const [ch, vol, arc] = await Promise.all([
    c.from("manga_chapters").select(CHAPTER_COLS).order("number", { ascending: true }),
    c.from("manga_volumes").select("id,series_id,number,title,synopsis,cover_asset_id,amazon_url"),
    c.from("manga_arcs").select("id,series_id,slug,title,description,sort"),
  ]);
  if (ch.error) fail(ch.error);
  // Volumes/arcs only label groups: a failure degrades to an ungrouped list.
  return {
    chapters: (ch.data as unknown as ChapterRow[] | null) ?? [],
    volumes: vol.error ? [] : ((vol.data as VolumeRow[] | null) ?? []),
    arcs: arc.error ? [] : ((arc.data as ArcRow[] | null) ?? []),
  };
}

export async function loadUpcoming(): Promise<UpcomingChapter[]> {
  const { data, error } = await db().rpc("manga_upcoming_chapters");
  if (error) fail(error);
  return Array.isArray(data) ? (data as UpcomingChapter[]) : [];
}

export async function loadChapterBySlug(slug: string): Promise<ChapterRow | null> {
  const { data, error } = await db().from("manga_chapters").select(CHAPTER_COLS).eq("slug", slug).maybeSingle();
  if (error) fail(error);
  return (data as unknown as ChapterRow | null) ?? null;
}

export async function loadVolumeAndArc(
  volumeId: string | null,
  arcId: string | null,
): Promise<{ volume: VolumeRow | null; arc: ArcRow | null }> {
  const c = db();
  const [vol, arc] = await Promise.all([
    volumeId
      ? c.from("manga_volumes").select("id,series_id,number,title,synopsis,cover_asset_id,amazon_url").eq("id", volumeId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    arcId
      ? c.from("manga_arcs").select("id,series_id,slug,title,description,sort").eq("id", arcId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  return {
    volume: vol.error ? null : ((vol.data as VolumeRow | null) ?? null),
    arc: arc.error ? null : ((arc.data as ArcRow | null) ?? null),
  };
}

export interface ProgressRowLite extends ProgressLike {
  chapter_id: string;
}

/** The signed-in reader's progress rows (own rows only, by RLS). */
export async function loadProgressMap(userId: string): Promise<Map<string, ProgressRowLite>> {
  const { data, error } = await db()
    .from("manga_reading_progress")
    .select("chapter_id,last_page,max_page,completed_at")
    .eq("user_id", userId);
  if (error) fail(error);
  const map = new Map<string, ProgressRowLite>();
  for (const row of (data as ProgressRowLite[] | null) ?? []) map.set(row.chapter_id, row);
  return map;
}

export async function loadChapterProgress(userId: string, chapterId: string): Promise<ProgressRowLite | null> {
  const { data, error } = await db()
    .from("manga_reading_progress")
    .select("chapter_id,last_page,max_page,completed_at")
    .eq("user_id", userId)
    .eq("chapter_id", chapterId)
    .maybeSingle();
  if (error) fail(error);
  return (data as ProgressRowLite | null) ?? null;
}
