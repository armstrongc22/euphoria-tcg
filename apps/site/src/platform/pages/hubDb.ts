/**
 * Public reads for the manga hub and roadmap (anon key, through RLS).
 * Failures resolve to empty lists: these pages must always render as a
 * polished pre-launch page rather than an error.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { RoadmapItem, UpcomingChapter } from "../types";
import type { HubChapter } from "./hubLogic";

const HUB_COLUMNS = "id,slug,number,title,summary,cover_asset_id,status,publish_at,access_level,free_from,preview_pages,mature,featured";

/** Released chapters, newest first. Filters status/publish_at in the query too (admins can see drafts via RLS). */
export async function loadHubChapters(limit = 30): Promise<HubChapter[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  try {
    const { data, error } = await client
      .from("manga_chapters")
      .select(HUB_COLUMNS)
      .eq("status", "published")
      .lte("publish_at", new Date().toISOString())
      .order("publish_at", { ascending: false })
      .limit(limit);
    if (error || !Array.isArray(data)) return [];
    return data as HubChapter[];
  } catch {
    return [];
  }
}

export async function loadUpcoming(): Promise<UpcomingChapter[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  try {
    const { data, error } = await client.rpc("manga_upcoming_chapters");
    if (error || !Array.isArray(data)) return [];
    return data as UpcomingChapter[];
  } catch {
    return [];
  }
}

const ROADMAP_COLUMNS =
  "id,category,title,body,status,goal_amount_cents,current_amount_cents,amount_note,image_asset_id,sort,published,published_at";

/** Published roadmap items. `null` = couldn't load (shown as a calm notice). */
export async function loadRoadmap(): Promise<RoadmapItem[] | null> {
  const client = getSupabaseClient();
  if (!client) return [];
  try {
    const { data, error } = await client
      .from("roadmap_items")
      .select(ROADMAP_COLUMNS)
      .eq("published", true)
      .order("sort", { ascending: true })
      .limit(200);
    if (error || !Array.isArray(data)) return null;
    return (data as RoadmapItem[]).map((r) => ({
      ...r,
      goal_amount_cents: r.goal_amount_cents === null ? null : Number(r.goal_amount_cents),
      current_amount_cents: r.current_amount_cents === null ? null : Number(r.current_amount_cents),
    }));
  } catch {
    return null;
  }
}
