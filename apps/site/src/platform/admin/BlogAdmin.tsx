/**
 * /admin/blog: every post, drafts included, in docket order, with a way into
 * the editor (BlogEditor.tsx). The public /blog shows the published ones.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Badge, formatDate, Loading, Notice } from "../ui";
import { errorText } from "./adminDb";
import { listBlogPosts, type BlogListRow } from "./blogDb";
import { BLOG_STATUS_LABEL } from "./blogEditorLogic";
import { DASH, TableWrap } from "./kit";

export function AdminBlog() {
  const [rows, setRows] = useState<BlogListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listBlogPosts());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby="adm-blog-h">
      <div className="adm-toolbar">
        <h2 id="adm-blog-h" className="adm-h2">
          Blog
        </h2>
        <Link to="/admin/blog/new" className="eu-btn eu-btn--purple eu-btn--sm">
          New post
        </Link>
      </div>
      <p className="pf-hint">
        Published posts appear on <Link to="/blog">the blog</Link> at /blog/&lt;slug&gt;. Drafts are only visible here.
      </p>
      {error ? (
        <Notice kind="error">
          Couldn't load the posts: {error}{" "}
          <button type="button" className="pf-link-btn" onClick={() => void load()}>
            Try again
          </button>
        </Notice>
      ) : null}
      {rows === null && !error ? <Loading label="Loading posts…" /> : null}
      {rows && rows.length === 0 ? <p className="pf-muted">No posts yet. Write the first one.</p> : null}
      {rows && rows.length > 0 ? (
        <TableWrap label="Blog posts">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col" className="num">
                  No.
                </th>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Updated</th>
                <th scope="col">Published</th>
                <th scope="col">
                  <span className="adm-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="num">{String(r.number).padStart(2, "0")}</td>
                  <td>
                    <Link to={`/admin/blog/${r.id}`} className="adm-strong-link">
                      {r.title}
                    </Link>
                    <span className="adm-sub">
                      /blog/{r.slug}
                      {r.kind === "restricted" ? " · restricted archive" : ""}
                    </span>
                  </td>
                  <td>
                    <Badge tone={r.status === "published" ? "new" : "draft"}>{BLOG_STATUS_LABEL[r.status] ?? r.status}</Badge>
                  </td>
                  <td className="nowrap">{formatDate(r.updated_at) || DASH}</td>
                  <td className="nowrap">{r.status === "published" ? formatDate(r.published_at) || DASH : DASH}</td>
                  <td className="nowrap">
                    <Link to={`/admin/blog/${r.id}`} aria-label={`Edit ${r.title}`}>
                      Edit
                    </Link>
                    {r.status === "published" ? (
                      <>
                        {" "}
                        ·{" "}
                        <a href={`/blog/${encodeURIComponent(r.slug)}`} target="_blank" rel="noopener noreferrer" aria-label={`View ${r.title} on the site (opens in a new tab)`}>
                          View ↗
                        </a>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : null}
    </section>
  );
}
