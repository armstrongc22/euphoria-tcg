/**
 * The blog editor's reads and writes on public.blog_posts, with the admin's own
 * session under RLS (admins see and write every row; only drafts can be
 * deleted). published_at is set by the database when a post is published.
 * Every write also drops the public pages' cached post list, so /blog shows
 * the change on the next visit in this tab.
 */
import { forgetBlogPosts } from "../../blog/blogData";
import type { BlogPostContent, BlogPostRow, BlogStatus } from "../../blog/blogLogic";
import { AdminDbError, db, friendlyDbError } from "./adminDb";
import { blogConflictMessage } from "./blogEditorLogic";

/** A row of the dashboard's post list. */
export interface BlogListRow {
  id: string;
  slug: string;
  number: number;
  title: string;
  kind: "article" | "restricted";
  status: BlogStatus;
  updated_at: string;
  published_at: string | null;
}

interface PgErrorLike {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

/** Resolves a query, with clear copy for a taken slug or number. */
async function runBlog<T>(q: PromiseLike<{ data: unknown; error: PgErrorLike | null }>): Promise<T> {
  let res: { data: unknown; error: PgErrorLike | null };
  try {
    res = await q;
  } catch (e) {
    throw new AdminDbError("network", e instanceof Error && e.message ? e.message : "Network error.");
  }
  if (res.error) {
    const conflict = blogConflictMessage(res.error);
    throw conflict !== null ? new AdminDbError(res.error.code ?? "23505", conflict) : friendlyDbError(res.error);
  }
  return res.data as T;
}

export function listBlogPosts(): Promise<BlogListRow[]> {
  return runBlog<BlogListRow[]>(
    db().from("blog_posts").select("id,slug,number,title,kind,status,updated_at,published_at").order("number"),
  );
}

export function loadBlogPost(id: string): Promise<BlogPostRow | null> {
  return runBlog<BlogPostRow | null>(db().from("blog_posts").select("*").eq("id", id).maybeSingle());
}

export async function createBlogPost(content: BlogPostContent, status: BlogStatus): Promise<BlogPostRow> {
  const row = await runBlog<BlogPostRow>(db().from("blog_posts").insert({ ...content, status }).select("*").single());
  forgetBlogPosts();
  return row;
}

/** Saves the content, and the status when given. */
export async function updateBlogPost(id: string, content: BlogPostContent, status?: BlogStatus): Promise<BlogPostRow> {
  const row = await runBlog<BlogPostRow>(
    db()
      .from("blog_posts")
      .update({ ...content, ...(status !== undefined ? { status } : {}) })
      .eq("id", id)
      .select("*")
      .single(),
  );
  forgetBlogPosts();
  return row;
}

/** Publishes or unpublishes without touching the content. */
export async function setBlogPostStatus(id: string, status: BlogStatus): Promise<BlogPostRow> {
  const row = await runBlog<BlogPostRow>(db().from("blog_posts").update({ status }).eq("id", id).select("*").single());
  forgetBlogPosts();
  return row;
}

/** Deletes a draft. Throws when nothing was deleted (it was published meanwhile, or is gone). */
export async function deleteBlogDraft(id: string): Promise<void> {
  const gone = await runBlog<Array<{ id: string }>>(
    db().from("blog_posts").delete().eq("id", id).eq("status", "draft").select("id"),
  );
  if (!gone || gone.length === 0) {
    throw new AdminDbError("not_deleted", "Only drafts can be deleted. Reload to see the post's current state.");
  }
  forgetBlogPosts();
}
