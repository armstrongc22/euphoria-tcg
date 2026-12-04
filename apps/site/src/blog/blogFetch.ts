/**
 * Read-only queries for the published blog posts, shared by the browser's
 * route loaders (blogLoaders.ts, the reader's own Supabase client) and the
 * build-time prerender (blogBuild.ts, an anonymous client). Both filter on
 * status = 'published' explicitly: RLS also lets an admin's session see drafts,
 * and the public pages must never show one.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { PUBLIC_POST_COLUMNS, rowToPost, rowsToPosts, type BlogPostRow } from "./blogLogic";
import type { BlogPost } from "./posts";

/** The part of a Supabase client these queries use. */
export type BlogClient = Pick<SupabaseClient, "from">;

function failure(error: { message?: string } | null): Error {
  return new Error(error?.message || "The blog couldn't be read.");
}

/** Every published post, in docket order. Throws when the read fails. */
export async function fetchPublishedPosts(client: BlogClient, signal?: AbortSignal): Promise<BlogPost[]> {
  let q = client
    .from("blog_posts")
    .select(PUBLIC_POST_COLUMNS)
    .eq("status", "published")
    .order("number", { ascending: true });
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (error) throw failure(error);
  return rowsToPosts((data ?? []) as unknown as BlogPostRow[]);
}

/** One published post by slug, or null when there is none. Throws when the read fails. */
export async function fetchPublishedPost(
  client: BlogClient,
  slug: string,
  signal?: AbortSignal,
): Promise<BlogPost | null> {
  let q = client.from("blog_posts").select(PUBLIC_POST_COLUMNS).eq("status", "published").eq("slug", slug);
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q.maybeSingle();
  if (error) throw failure(error);
  return data ? rowToPost(data as unknown as BlogPostRow) : null;
}
