/** public.blog_posts rows for the blog tests, built from the posts in posts.ts. */
import { postToContent, type BlogPostRow } from "../../src/blog/blogLogic";
import type { BlogPost } from "../../src/blog/posts";

export const PUBLISHED_AT = "2026-12-01T12:00:00.000Z";

/** A post as the table would return it (published, unless `extra` says otherwise). */
export function rowFor(post: BlogPost, extra: Partial<BlogPostRow> = {}): BlogPostRow {
  return {
    id: `id-${post.slug}`,
    ...postToContent(post),
    status: "published",
    published_at: PUBLISHED_AT,
    source_doc: post.sourceDoc === "" ? null : post.sourceDoc,
    created_at: PUBLISHED_AT,
    updated_at: PUBLISHED_AT,
    ...extra,
  };
}
