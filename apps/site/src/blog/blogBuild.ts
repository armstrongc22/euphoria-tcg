/**
 * The posts the prerender writes (scripts/prerender.ts, through
 * entry-server.tsx). With the manga platform off: posts.ts, as always. With it
 * on: the published rows of public.blog_posts, read once at build time with
 * the same public Supabase URL and publishable key the browser client uses
 * (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) in a read-only, anonymous
 * request.
 *
 * When that read fails the build carries on without the posts (posts: null):
 * /blog is prerendered without its entries and no post pages are written,
 * rather than shipping a stale copy. The app reads them in the browser.
 */
import { createClient } from "@supabase/supabase-js";
import { readSupabaseConfig, type SupabaseConfig } from "@euphoria/core/supabase-config";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { fetchPublishedPosts } from "./blogFetch";
import { BLOG_POSTS, type BlogPost } from "./posts";

export interface BuildBlog {
  /** The posts to prerender, or null when they couldn't be read. */
  readonly posts: readonly BlogPost[] | null;
  /** Why they couldn't be read (null when they were). */
  readonly problem: string | null;
}

export type BuildFetch = (config: SupabaseConfig, signal: AbortSignal) => Promise<readonly BlogPost[]>;

const TIMEOUT_MS = 20_000;

/** An anonymous, session-less client: nothing is stored or refreshed at build time. */
const fetchWithSupabase: BuildFetch = (config, signal) =>
  fetchPublishedPosts(
    createClient(config.url, config.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
    signal,
  );

export async function loadBlogForBuild(opts: {
  enabled: boolean;
  config: SupabaseConfig | null;
  fetchPosts?: BuildFetch;
  timeoutMs?: number;
}): Promise<BuildBlog> {
  if (!opts.enabled) return { posts: BLOG_POSTS, problem: null };
  if (opts.config === null) {
    return { posts: null, problem: "VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY aren't set, so the published posts can't be read" };
  }
  try {
    const posts = await (opts.fetchPosts ?? fetchWithSupabase)(opts.config, AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS));
    return { posts, problem: null };
  } catch (e) {
    const why = e instanceof Error && e.message ? e.message : String(e);
    return { posts: null, problem: `the published posts couldn't be read (${why})` };
  }
}

/** The build's own configuration: the flag and the Supabase env inlined into this bundle. */
export function loadBlogForPrerender(): Promise<BuildBlog> {
  return loadBlogForBuild({ enabled: MANGA_PLATFORM_ENABLED, config: readSupabaseConfig() });
}
