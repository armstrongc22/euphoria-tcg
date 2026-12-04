/**
 * Route loaders for /blog and /blog/:slug when the manga platform is built in
 * (routes.tsx attaches them only then). They read the published posts with the
 * visitor's Supabase client (anonymous unless signed in; the query filters on
 * status = 'published' either way) and keep the list for a minute, so moving
 * between the archive and its entries doesn't refetch.
 *
 * During the prerender they answer from the posts the build read
 * (blogData.primeBlogForPrerender) and never touch the network.
 */
import type { LoaderFunctionArgs } from "react-router-dom";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { BLOG_SLUG_RE, neighbours, withPost } from "./blogLogic";
import { fetchPublishedPost, fetchPublishedPosts } from "./blogFetch";
import {
  blogPrerendering,
  freshBlogPosts,
  knownBlogPosts,
  rememberBlogPost,
  rememberBlogPosts,
  type BlogIndexData,
  type BlogLoadState,
  type BlogPostData,
} from "./blogData";
import type { BlogPost } from "./posts";

/** How long a read list is reused before the next navigation reads it again. */
export const BLOG_LIST_MAX_AGE_MS = 60_000;

interface ListResult {
  posts: readonly BlogPost[];
  state: BlogLoadState;
  /** The list came from this page load's cache (it may predate a new post). */
  cached: boolean;
}

const NONE = { prev: undefined, next: undefined };

async function publishedList(signal: AbortSignal | undefined): Promise<ListResult> {
  if (blogPrerendering()) {
    const posts = knownBlogPosts();
    return posts === null ? { posts: [], state: "pending", cached: true } : { posts, state: "ready", cached: true };
  }
  const fresh = freshBlogPosts(BLOG_LIST_MAX_AGE_MS);
  if (fresh !== null) return { posts: fresh, state: "ready", cached: true };
  const client = getSupabaseClient();
  if (client === null) return { posts: [], state: "unavailable", cached: false };
  try {
    const posts = await fetchPublishedPosts(client, signal);
    rememberBlogPosts(posts);
    return { posts, state: "ready", cached: false };
  } catch (e) {
    if (signal?.aborted) throw e;
    // A stale list is better than none.
    const stale = knownBlogPosts();
    return stale !== null ? { posts: stale, state: "ready", cached: true } : { posts: [], state: "unavailable", cached: false };
  }
}

export async function blogIndexLoader({ request }: LoaderFunctionArgs): Promise<BlogIndexData> {
  const { posts, state } = await publishedList(request.signal);
  return { posts, state };
}

export async function blogPostLoader({ params, request }: LoaderFunctionArgs): Promise<BlogPostData> {
  const slug = params["slug"] ?? "";
  const list = await publishedList(request.signal);
  if (list.state !== "ready") return { post: undefined, ...NONE, state: list.state };
  let posts = list.posts;
  let post = posts.find((p) => p.slug === slug);
  if (post === undefined && list.cached && !blogPrerendering() && BLOG_SLUG_RE.test(slug)) {
    // Published since the list was read? Ask for it alone.
    const client = getSupabaseClient();
    try {
      const one = client !== null ? await fetchPublishedPost(client, slug, request.signal) : null;
      if (one !== null) {
        rememberBlogPost(one);
        posts = withPost(posts, one);
        post = one;
      }
    } catch (e) {
      if (request.signal.aborted) throw e;
      /* the list's answer stands */
    }
  }
  return { post, ...(post !== undefined ? neighbours(posts, slug) : NONE), state: "ready" };
}
