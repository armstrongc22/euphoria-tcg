/**
 * /manga/chapters — every released chapter, grouped by volume then arc, plus
 * announced "coming soon" teasers. Admins see unreleased rows through RLS, so
 * this public list filters to released chapters itself.
 */
import "./catalogue.css";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import type { ChapterRow, UpcomingChapter } from "../types";
import { Badge, chapterLabel, formatDate, formatDateTime, Loading, Notice } from "../ui";
import { loadCatalogue, loadProgressMap, loadUpcoming, type Catalogue, type ProgressRowLite } from "./catalogueDb";
import { chapterBadges, groupChapters, isReleasedRow, readState, readStateLabel } from "./catalogueLogic";
import { CoverImage } from "./CoverImage";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: Catalogue };

export function ChapterList() {
  usePageTitle("Chapters");
  const { ready, user } = useAuth();
  const uid = user?.id ?? null;
  const [state, setState] = useState<State>({ status: "loading" });
  const [upcoming, setUpcoming] = useState<UpcomingChapter[]>([]);
  const [progress, setProgress] = useState<Map<string, ProgressRowLite> | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    loadCatalogue().then(
      (data) => alive && setState({ status: "ready", data }),
      (e: unknown) =>
        alive &&
        setState({
          status: "error",
          message: e instanceof Error && e.message ? e.message : "Couldn't load chapters. Please try again.",
        }),
    );
    // Teasers are optional: a failure just hides the section.
    loadUpcoming().then(
      (rows) => alive && setUpcoming(rows),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (!ready || !uid) {
      setProgress(null);
      return;
    }
    let alive = true;
    loadProgressMap(uid).then(
      (m) => alive && setProgress(m),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [ready, uid]);

  const view = useMemo(() => {
    if (state.status !== "ready") return null;
    const now = Date.now();
    const released = state.data.chapters.filter((c) => isReleasedRow(c, now));
    return { now, released, groups: groupChapters(released, state.data.volumes, state.data.arcs) };
  }, [state]);

  const showVolumes = view !== null && view.groups.some((g) => g.volume !== null);

  return (
    <div className="pf-page cat-page">
      <p className="pf-eyebrow">EUPHORIA manga</p>
      <h1 className="pf-title">Chapters</h1>

      {state.status === "loading" ? <Loading label="Loading chapters…" /> : null}
      {state.status === "error" ? (
        <Notice kind="error">
          {state.message}{" "}
          <button type="button" className="pf-link-btn" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        </Notice>
      ) : null}

      {view && view.released.length === 0 ? (
        <section className="pf-panel cat-empty" aria-labelledby="cat-empty-title">
          <h2 id="cat-empty-title">Chapters will appear here as they're released</h2>
          <p className="pf-muted">
            {upcoming.length > 0
              ? "Take a look at what's coming up below, or catch up on the story so far."
              : "Catch up on the story and how to follow along on the manga page."}
          </p>
          <Link to="/manga" className="eu-btn eu-btn--red eu-btn--sm">
            Go to the manga page
          </Link>
        </section>
      ) : null}

      {view?.groups.map((g) => {
        const ArcHeading = showVolumes ? "h3" : "h2";
        return (
          <section
            key={g.key}
            className="cat-volume"
            aria-labelledby={showVolumes ? `cat-vol-${g.key}` : undefined}
          >
            {showVolumes ? (
              <h2 id={`cat-vol-${g.key}`} className="cat-volume__title">
                {g.volume ? `Volume ${g.volume.number}` : "More chapters"}
                {g.volume?.title ? <span className="cat-volume__name">{g.volume.title}</span> : null}
              </h2>
            ) : null}
            {g.arcs.map((a) => (
              <div key={a.key} className="cat-arc">
                {a.arc ? <ArcHeading className="cat-arc__title">{a.arc.title}</ArcHeading> : null}
                <ol className="cat-grid">
                  {a.chapters.map((ch) => (
                    <li key={ch.id}>
                      <ChapterCard ch={ch} now={view.now} progress={progress ? (progress.get(ch.id) ?? null) : undefined} />
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </section>
        );
      })}

      {upcoming.length > 0 ? (
        <section className="pf-section cat-upcoming" aria-labelledby="cat-upcoming-title">
          <h2 id="cat-upcoming-title">Coming soon</h2>
          <ul className="cat-upcoming__list">
            {upcoming.map((u) => (
              <li key={u.slug} className="cat-upcoming__item">
                <span className="cat-upcoming__label">{chapterLabel(u.number)}</span>
                <span className="cat-upcoming__title">{u.title}</span>
                <time className="cat-upcoming__date" dateTime={u.publish_at}>
                  {formatDateTime(u.publish_at)}
                </time>
                <Badge tone={u.access_level === "free" ? "free" : "premium"}>
                  {u.access_level === "free" ? "Free" : "Premium"}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ChapterCard({
  ch,
  now,
  progress,
}: {
  ch: ChapterRow;
  now: number;
  /** undefined = not signed in (no reading state shown); null = signed in, unread. */
  progress: ProgressRowLite | null | undefined;
}) {
  const label = chapterLabel(ch.number);
  const rs = progress === undefined ? null : readState(progress);
  return (
    <Link to={`/manga/chapter/${ch.slug}`} className="cat-card">
      <CoverImage assetId={ch.cover_asset_id} label={label} className="cat-card__cover" />
      <span className="cat-card__body">
        <span className="cat-card__label">{label}</span>
        <span className="cat-card__title">{ch.title}</span>
        {ch.summary ? <span className="cat-card__summary">{ch.summary}</span> : null}
        <span className="cat-card__meta">
          {ch.publish_at ? <time dateTime={ch.publish_at}>{formatDate(ch.publish_at)}</time> : null}
          {rs ? <span className={`cat-state cat-state--${rs.kind}`}>{readStateLabel(rs)}</span> : null}
        </span>
        <span className="pf-badges">
          {chapterBadges(ch, now).map((b) => (
            <Badge key={b.label} tone={b.tone}>
              {b.label}
            </Badge>
          ))}
        </span>
      </span>
    </Link>
  );
}
