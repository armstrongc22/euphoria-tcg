/** Chapter list for the euphoria series (admins see every row through RLS). */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ChapterRow } from "../types";
import { Badge, formatDateTime, Loading, Notice } from "../ui";
import { chapterState, localTimeZone, normalizeChapterNumber, type ChapterState } from "./adminLogic";
import { db, errorText, loadSeries, run } from "./adminDb";
import { DASH, StateBadge, TableWrap } from "./kit";

type Filter = "all" | ChapterState;

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "published", label: "Published" },
  { value: "archived", label: "Archived" },
];

export function AdminChapters() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ChapterRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    setError(null);
    try {
      const series = await loadSeries();
      const data = await run<ChapterRow[]>(
        db().from("manga_chapters").select("*").eq("series_id", series.id).order("number", { ascending: false }),
      );
      setRows(data ?? []);
      setNow(Date.now());
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, draft: 0, scheduled: 0, published: 0, archived: 0 };
    for (const r of rows ?? []) {
      c.all++;
      c[chapterState(r, now)]++;
    }
    return c;
  }, [rows, now]);

  const visible = useMemo(
    () => (rows ?? []).filter((r) => filter === "all" || chapterState(r, now) === filter),
    [rows, filter, now],
  );

  return (
    <section aria-labelledby="adm-chapters-h">
      <div className="adm-toolbar">
        <h2 id="adm-chapters-h" className="adm-h2">
          Chapters
        </h2>
        <label className="adm-inline-field">
          <span>Show</span>
          <select className="pf-select" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label} ({counts[f.value]})
              </option>
            ))}
          </select>
        </label>
        <Link to="/admin/chapters/new" className="eu-btn eu-btn--purple eu-btn--sm">
          New chapter
        </Link>
      </div>

      {error ? (
        <Notice kind="error">
          Couldn't load chapters: {error}{" "}
          <button type="button" className="pf-link-btn" onClick={() => void load()}>
            Retry
          </button>
        </Notice>
      ) : null}
      {rows === null && !error ? <Loading label="Loading chapters…" /> : null}

      {rows !== null && visible.length === 0 ? (
        <p className="pf-muted">{rows.length === 0 ? "No chapters yet. Create the first one." : "No chapters match this filter."}</p>
      ) : null}

      {visible.length > 0 ? (
        <>
          <p className="pf-hint">Dates are shown in your timezone ({localTimeZone()}).</p>
          <TableWrap label="Chapters">
            <table className="adm-table adm-table--rows">
              <thead>
                <tr>
                  <th scope="col">No.</th>
                  <th scope="col">Title</th>
                  <th scope="col">State</th>
                  <th scope="col">Access</th>
                  <th scope="col" className="num">
                    Pages
                  </th>
                  <th scope="col">Release</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const state = chapterState(r, now);
                  const href = `/admin/chapters/${r.id}`;
                  return (
                    <tr
                      key={r.id}
                      className="adm-row-link"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("a,button")) return;
                        navigate(href);
                      }}
                    >
                      <td className="nowrap">{normalizeChapterNumber(r.number)}</td>
                      <td>
                        <Link to={href} className="adm-strong-link">
                          {r.title}
                        </Link>
                        <span className="adm-sub">/{r.slug}</span>
                      </td>
                      <td>
                        <StateBadge state={state} />
                      </td>
                      <td>
                        <span className="pf-badges">
                          {r.access_level === "free" ? (
                            <Badge tone="free">Free</Badge>
                          ) : (
                            <Badge tone="premium">Premium</Badge>
                          )}
                          {r.mature ? <Badge tone="mature">Mature</Badge> : null}
                        </span>
                        {r.access_level === "premium" ? (
                          <span className="adm-sub">
                            {r.preview_pages} preview page{r.preview_pages === 1 ? "" : "s"}
                            {r.free_from ? ` · free from ${formatDateTime(r.free_from)}` : ""}
                          </span>
                        ) : null}
                      </td>
                      <td className="num">{r.page_count}</td>
                      <td className="nowrap">{r.publish_at ? formatDateTime(r.publish_at) : DASH}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </>
      ) : null}
    </section>
  );
}
