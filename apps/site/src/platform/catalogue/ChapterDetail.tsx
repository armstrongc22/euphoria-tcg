/**
 * /manga/chapter/:slug — one chapter's page: cover, synopsis, facts, and the
 * way into the reader. RLS hides unreleased chapters from the public; admins
 * get the row anyway, so unreleased rows are treated as "not found" here too
 * and admins are offered a preview link instead (the Worker decides access).
 */
import "./catalogue.css";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import { localProgress } from "../reader/readerDb";
import { amazonUrlFor } from "../reader/readerLogic";
import { usePublicSettings } from "../settings";
import { track } from "../track";
import type { ArcRow, ChapterRow, VolumeRow } from "../types";
import { Badge, chapterLabel, formatDate, Loading, Notice } from "../ui";
import { loadChapterBySlug, loadChapterProgress, loadVolumeAndArc } from "./catalogueDb";
import { chapterBadges, isReleasedRow, readCta, type ProgressLike } from "./catalogueLogic";
import { CoverImage } from "./CoverImage";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; row: ChapterRow | null };

export function ChapterDetail() {
  const { slug = "" } = useParams();
  const { ready, user, me } = useAuth();
  const uid = user?.id ?? null;
  const { settings } = usePublicSettings();
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [context, setContext] = useState<{ volume: VolumeRow | null; arc: ArcRow | null }>({ volume: null, arc: null });
  const [progress, setProgress] = useState<ProgressLike | null>(null);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    setContext({ volume: null, arc: null });
    loadChapterBySlug(slug).then(
      (row) => {
        if (!alive) return;
        setState({ status: "ready", row });
        if (row && (row.volume_id || row.arc_id)) {
          loadVolumeAndArc(row.volume_id, row.arc_id).then(
            (c) => alive && setContext(c),
            () => undefined,
          );
        }
      },
      (e: unknown) =>
        alive &&
        setState({
          status: "error",
          message: e instanceof Error && e.message ? e.message : "Couldn't load this chapter.",
        }),
    );
    return () => {
      alive = false;
    };
  }, [slug, attempt]);

  const row = state.status === "ready" ? state.row : null;
  const released = row !== null && isReleasedRow(row);
  const chapterId = released ? row.id : null;

  useEffect(() => {
    setProgress(null);
    if (!chapterId || !ready) return;
    if (!uid) {
      const lp = localProgress(chapterId);
      setProgress(lp ? { last_page: lp.lastPage, max_page: lp.maxPage, completed_at: lp.completedAt } : null);
      return;
    }
    let alive = true;
    loadChapterProgress(uid, chapterId).then(
      (p) => alive && setProgress(p),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [chapterId, ready, uid]);

  usePageTitle(row && released ? `${chapterLabel(row.number)}: ${row.title}` : "Chapter");

  if (state.status === "loading") {
    return (
      <div className="pf-page">
        <Loading label="Loading chapter…" />
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="pf-page pf-medium">
        <Notice kind="error">
          {state.message}{" "}
          <button type="button" className="pf-link-btn" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        </Notice>
        <p>
          <Link to="/manga/chapters" className="cat-back">
            ← All chapters
          </Link>
        </p>
      </div>
    );
  }
  if (!row || !released) {
    return (
      <div className="pf-page pf-medium cat-missing">
        <p className="pf-eyebrow">EUPHORIA manga</p>
        <h1 className="pf-title">Chapter not found</h1>
        <p className="pf-lede">This chapter doesn't exist or hasn't been released yet.</p>
        {row ? (
          // Only an admin session can read an unreleased row (RLS).
          <Notice kind="warn">
            <strong>Admin:</strong> “{row.title}” isn't released, so readers can't see it.{" "}
            <Link to={`/manga/read/${row.slug}?preview=1`}>Preview in the reader</Link>
          </Notice>
        ) : null}
        <div className="pf-actions cat-missing__actions">
          <Link to="/manga/chapters" className="eu-btn eu-btn--red">
            Browse chapters
          </Link>
        </div>
      </div>
    );
  }

  const label = chapterLabel(row.number);
  const cta = readCta({ row, viewerPremium: me?.premium.active === true, progress });
  const amazon = amazonUrlFor(row.amazon_url, settings);
  const { volume, arc } = context;

  return (
    <article className="pf-page cat-detail">
      <p className="cat-crumbs">
        <Link to="/manga/chapters" className="cat-back">
          ← All chapters
        </Link>
      </p>
      <div className="cat-detail__grid">
        <CoverImage assetId={row.cover_asset_id} label={label} className="cat-detail__cover" eager />
        <div className="cat-detail__info">
          <p className="pf-eyebrow">
            {label}
            {volume ? ` · Volume ${volume.number}` : ""}
            {arc ? ` · ${arc.title}` : ""}
          </p>
          <h1 className="pf-title">{row.title}</h1>
          <div className="pf-badges">
            {chapterBadges(row).map((b) => (
              <Badge key={b.label} tone={b.tone}>
                {b.label}
              </Badge>
            ))}
          </div>
          <dl className="cat-facts">
            {row.publish_at ? (
              <div>
                <dt>Released</dt>
                <dd>
                  <time dateTime={row.publish_at}>{formatDate(row.publish_at)}</time>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Pages</dt>
              <dd>{row.page_count}</dd>
            </div>
            {cta.previewOnly ? (
              <div>
                <dt>Free preview</dt>
                <dd>{cta.previewPages > 0 ? `${cta.previewPages} ${cta.previewPages === 1 ? "page" : "pages"}` : "None"}</dd>
              </div>
            ) : null}
          </dl>
          {row.summary ? <p className="pf-lede cat-detail__summary">{row.summary}</p> : null}
          {row.mature ? (
            <Notice kind="warn">
              <strong>Content warning:</strong>{" "}
              {row.content_warning?.trim() || "This chapter contains mature themes that may not be suitable for all readers."}
            </Notice>
          ) : null}
          <div className="pf-actions cat-detail__actions">
            <Link to={cta.href} className="eu-btn eu-btn--red">
              {cta.label}
            </Link>
            {cta.previewOnly ? (
              <Link
                to="/premium"
                className="eu-btn eu-btn--purple"
                onClick={() => track("cta_click", { cta: "subscribe", chapterId: row.id })}
              >
                Get Premium
              </Link>
            ) : null}
            {amazon ? (
              <a
                href={amazon}
                className="eu-btn eu-btn--plain"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("cta_click", { cta: "amazon", chapterId: row.id })}
              >
                Buy on Amazon<span className="cat-sr"> (opens in a new tab)</span>
              </a>
            ) : null}
          </div>
          {cta.previewOnly && cta.previewPages > 0 ? (
            <p className="pf-hint">
              The first {cta.previewPages} {cta.previewPages === 1 ? "page is" : "pages are"} free to read. The rest
              of the chapter is for Premium members.
            </p>
          ) : null}
        </div>
      </div>
      {row.synopsis ? (
        <section className="pf-section cat-synopsis" aria-labelledby="cat-synopsis-title">
          <h2 id="cat-synopsis-title">Synopsis</h2>
          <p>{row.synopsis}</p>
        </section>
      ) : null}
    </article>
  );
}
