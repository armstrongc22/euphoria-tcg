/**
 * Where the blog pages get their posts.
 *
 * - Flag off (production today): the static list in posts.ts, exactly as
 *   before. Nothing is fetched and no route has a loader.
 * - Flag on (VITE_MANGA_PLATFORM=1): the published rows of public.blog_posts,
 *   read by the /blog and /blog/:slug route loaders (blogLoaders.ts) before the
 *   page renders, so a prerendered page stays on screen until the app can show
 *   the same page. The prerender primes this module with the posts it read at
 *   build time (blogBuild.ts) and never fetches while rendering.
 *
 * The posts known in this page load are kept here too, so the route metadata
 * (seo/meta.ts) can describe a post that was published after the build.
 */
import { useLoaderData } from "react-router-dom";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { withPost } from "./blogLogic";
import { adjacentPosts, BLOG_POSTS, findPost, type BlogPost } from "./posts";

/**
 * ready: the list is the published posts. pending: not known yet (a prerender
 * whose build-time read failed; the app loads them in the browser).
 * unavailable: the read failed in the browser.
 */
export type BlogLoadState = "ready" | "pending" | "unavailable";

export interface BlogIndexData {
  readonly posts: readonly BlogPost[];
  readonly state: BlogLoadState;
}

export interface BlogPostData {
  readonly post: BlogPost | undefined;
  readonly prev: BlogPost | undefined;
  readonly next: BlogPost | undefined;
  readonly state: BlogLoadState;
}

// ── The posts this page load knows ───────────────────────────────────────────

const known: { posts: readonly BlogPost[] | null; at: number; prerender: boolean } = {
  posts: MANGA_PLATFORM_ENABLED ? null : BLOG_POSTS,
  at: 0,
  prerender: false,
};

/** The published posts as last read (docket order), or null when not read yet. */
export function knownBlogPosts(): readonly BlogPost[] | null {
  return known.posts;
}

/** The known list when it was read within `maxAgeMs`, else null. */
export function freshBlogPosts(maxAgeMs: number, now: number = Date.now()): readonly BlogPost[] | null {
  if (known.posts === null) return null;
  if (known.prerender || !MANGA_PLATFORM_ENABLED) return known.posts;
  return now - known.at <= maxAgeMs ? known.posts : null;
}

export function rememberBlogPosts(posts: readonly BlogPost[], now: number = Date.now()): void {
  known.posts = posts;
  known.at = now;
}

/** Adds one post read on its own (published after the list was read). */
export function rememberBlogPost(post: BlogPost): void {
  if (known.posts !== null) known.posts = withPost(known.posts, post);
}

/** Drops the cached list (the dashboard calls this after every blog write). */
export function forgetBlogPosts(): void {
  if (!MANGA_PLATFORM_ENABLED || known.prerender) return;
  known.posts = null;
  known.at = 0;
}

/**
 * The prerender's posts (null when the build couldn't read them). From now on
 * the loaders answer from these and never fetch.
 */
export function primeBlogForPrerender(posts: readonly BlogPost[] | null): void {
  known.posts = posts;
  known.at = 0;
  known.prerender = true;
}

export function blogPrerendering(): boolean {
  return known.prerender;
}

// ── The pages' hooks ─────────────────────────────────────────────────────────

const STATIC_INDEX: BlogIndexData = { posts: BLOG_POSTS, state: "ready" };
const PENDING_INDEX: BlogIndexData = { posts: [], state: "pending" };
const PENDING_POST: BlogPostData = { post: undefined, prev: undefined, next: undefined, state: "pending" };

/** /blog's posts: posts.ts with the flag off, the route loader's with it on. */
export function useBlogIndexData(): BlogIndexData {
  if (!MANGA_PLATFORM_ENABLED) return STATIC_INDEX;
  // MANGA_PLATFORM_ENABLED is a build-time constant, so every render takes the same branch.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return (useLoaderData() as BlogIndexData | undefined) ?? PENDING_INDEX;
}

/** /blog/:slug's post and its docket neighbours (same sources as useBlogIndexData). */
export function useBlogPostData(slug: string | undefined): BlogPostData {
  if (!MANGA_PLATFORM_ENABLED) {
    const post = slug !== undefined ? findPost(slug) : undefined;
    const { prev, next } = slug !== undefined ? adjacentPosts(slug) : { prev: undefined, next: undefined };
    return { post, prev, next, state: "ready" };
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return (useLoaderData() as BlogPostData | undefined) ?? PENDING_POST;
}
