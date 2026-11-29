/**
 * /manga with the platform on: the manga's front page. The artwork leads: the
 * featured chapter's cover as a framed plate beside its title and summary,
 * then the reader's place (Continue reading), the chapters by volume, what is
 * coming, and a quiet note about Premium. Support routes and the Founder List
 * close the page.
 *
 * With zero released chapters it reads as a pre-launch page (no empty chapter
 * UI). `<section id="kickstarter">` always holds the Founder List form: the
 * menu links to /manga#kickstarter, and the Founder List is never merged with
 * accounts.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { InterestForm } from "../../signup/InterestForm";
import { usePageTitle } from "../../usePageTitle";
import { publicMediaUrl } from "../api";
import { useAuth } from "../auth";
import { loadCatalogue, loadProgressMap, loadUpcoming, type Catalogue } from "../catalogue/catalogueDb";
import { groupChapters, isReleasedRow, readState, type ProgressLike } from "../catalogue/catalogueLogic";
import { localProgress } from "../reader/readerDb";
import { usePublicSettings } from "../settings";
import { track, type TrackCta } from "../track";
import type { ChapterRow, UpcomingChapter } from "../types";
import { Badge, Loading, Notice, chapterLabel, formatDate } from "../ui";
import {
  amazonStoreUrl,
  chapterBadges,
  isFreeNow,
  kickstarterInfo,
  missionText,
  pickFeatured,
  premiumInfo,
  upcomingSorted,
  type KickstarterInfo,
} from "./hubLogic";
import "./pages.css";

const cta = (name: TrackCta) => () => track("cta_click", { cta: name });

const chapterPath = (slug: string) => `/manga/chapter/${encodeURIComponent(slug)}`;
const readPath = (slug: string) => `/manga/read/${encodeURIComponent(slug)}`;

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** `at`: when the catalogue arrived, the "now" its release checks use. */
  | { status: "ready"; data: Catalogue; at: number };

export function MangaHub() {
  usePageTitle("Manga");
  const location = useLocation();
  const { settings, loaded: settingsLoaded } = usePublicSettings();
  const { ready, user } = useAuth();
  const uid = user?.id ?? null;
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [upcoming, setUpcoming] = useState<UpcomingChapter[]>([]);
  const [progress, setProgress] = useState<Map<string, ProgressLike>>(new Map());

  useEffect(() => {
    let alive = true;
    setLoad({ status: "loading" });
    loadCatalogue().then(
      (data) => alive && setLoad({ status: "ready", data, at: Date.now() }),
      (e: unknown) =>
        alive &&
        setLoad({ status: "error", message: e instanceof Error && e.message ? e.message : "Couldn't load chapters." }),
    );
    loadUpcoming().then(
      (rows) => alive && setUpcoming(rows),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  const now = load.status === "ready" ? load.at : 0;
  const released = useMemo(
    () => (load.status === "ready" ? load.data.chapters.filter((c) => isReleasedRow(c, now)) : []),
    [load, now],
  );

  // Where the reader is: their account's progress, else this browser's.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    if (uid) {
      loadProgressMap(uid).then(
        (m) => alive && setProgress(m),
        () => undefined,
      );
    } else {
      const m = new Map<string, ProgressLike>();
      for (const c of released) {
        const p = localProgress(c.id);
        if (p) m.set(c.id, { last_page: p.lastPage, max_page: p.maxPage, completed_at: p.completedAt });
      }
      setProgress(m);
    }
    return () => {
      alive = false;
    };
  }, [ready, uid, released]);

  // The page is lazy-loaded, so the browser's own #kickstarter jump happens
  // before the section exists. Re-apply it once the hero has settled.
  const settled = load.status !== "loading";
  useEffect(() => {
    if (!settled || location.hash !== "#kickstarter") return;
    document.getElementById("kickstarter")?.scrollIntoView?.({ block: "start" });
  }, [settled, location.hash]);

  const featured = pickFeatured(released, now);
  const catalogue = load.status === "ready" ? load.data : null;
  const groups = groupChapters(released, catalogue?.volumes ?? [], catalogue?.arcs ?? []);
  const soon = upcomingSorted(upcoming, now).slice(0, 6);
  const premium = premiumInfo(settings);
  const ks = kickstarterInfo(settings);
  const amazon = amazonStoreUrl(settings);
  const hasReleased = released.length > 0;
  const pageOf = (id: string): number => progress.get(id)?.last_page ?? 1;
  // The latest chapter in the story the reader has started and not finished.
  const resume = [...released].reverse().find((c) => readState(progress.get(c.id)).kind === "continue" && pageOf(c.id) > 1);

  return (
    <div className="pf-page mh">
      {load.status === "loading" ? (
        <section className="mh-hero mh-hero--loading" aria-busy="true">
          <Loading label="Loading the latest chapters…" />
        </section>
      ) : featured ? (
        <FeaturedHero chapter={featured} now={now} progress={progress.get(featured.id) ?? null} />
      ) : (
        <PrelaunchHero ks={ks} />
      )}

      {load.status === "error" ? (
        <div className="mh-error">
          <Notice kind="error">{load.message}</Notice>
          <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {resume && resume.id !== featured?.id ? (
        <Link to={`${readPath(resume.slug)}?page=${pageOf(resume.id)}`} className="mh-resume">
          <span className="mh-resume__label">Continue reading</span>
          <span className="mh-resume__title">
            {chapterLabel(resume.number)} · {resume.title}
          </span>
          <span className="mh-resume__page">Page {pageOf(resume.id)}</span>
        </Link>
      ) : null}

      {hasReleased ? (
        <section className="mh-section" aria-labelledby="hub-latest">
          <div className="mh-section__head">
            <h2 className="bw-heading" id="hub-latest">
              Latest chapters
            </h2>
            <Link to="/manga/chapters" className="bw-more">
              The full archive
            </Link>
          </div>
          {groups.map((g) => (
            <div key={g.key} className="mh-volume">
              {g.volume ? (
                <h3 className="mh-volume__title">
                  Volume {g.volume.number}
                  {g.volume.title ? <span> · {g.volume.title}</span> : null}
                </h3>
              ) : null}
              <ol className="mh-index" reversed>
                {g.arcs
                  .flatMap((a) => a.chapters)
                  .reverse()
                  .map((ch) => (
                    <li key={ch.id}>
                      <ChapterRowItem chapter={ch} now={now} progress={progress.get(ch.id) ?? null} />
                    </li>
                  ))}
              </ol>
            </div>
          ))}
        </section>
      ) : null}

      {soon.length > 0 ? (
        <section className="mh-section" aria-labelledby="hub-soon">
          <h2 className="bw-heading" id="hub-soon">
            Coming soon
          </h2>
          <ul className="mh-soon">
            {soon.map((ch) => (
              <li key={ch.slug} className="mh-soon__item">
                <Cover assetId={ch.cover_asset_id} label={chapterLabel(ch.number)} small />
                <div>
                  <p className="mh-row__num">{chapterLabel(ch.number)}</p>
                  <p className="mh-row__title">{ch.title}</p>
                  {ch.summary ? <p className="mh-row__summary">{ch.summary}</p> : null}
                  <p className="bw-meta">
                    <time dateTime={ch.publish_at}>Releases {formatDate(ch.publish_at)}</time>
                  </p>
                  <div className="pf-badges">
                    {ch.access_level === "free" ? <Badge tone="free">Free</Badge> : <Badge tone="premium">Premium</Badge>}
                    <Badge tone="scheduled">Coming soon</Badge>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {settingsLoaded ? (
        <section className="mh-premium" aria-labelledby="hub-premium">
          {premium.enabled ? (
            <>
              <div>
                <p className="pf-eyebrow">Membership</p>
                <h2 className="bw-subheading" id="hub-premium">
                  {premium.name}
                </h2>
                <p className="mh-premium__line">
                  Every premium chapter in full, as it releases.
                  {premium.priceLabel ? <span className="mh-premium__price"> {premium.priceLabel}</span> : null}
                </p>
              </div>
              <Link to="/premium" className="eu-btn eu-btn--plain" onClick={cta("subscribe")}>
                See {premium.name}
              </Link>
            </>
          ) : (
            <>
              <div>
                <p className="pf-eyebrow">Membership</p>
                <h2 className="bw-subheading" id="hub-premium">
                  Premium is on the way
                </h2>
                <p className="mh-premium__line">
                  A subscription for reading every EUPHORIA chapter is being prepared. Join the Founder List to hear
                  first when it opens.
                </p>
              </div>
              <a href="#kickstarter" className="eu-btn eu-btn--plain" onClick={cta("founder_list")}>
                Join the Founder List
              </a>
            </>
          )}
        </section>
      ) : null}

      <section className="mh-section mh-world" aria-labelledby="hub-vision">
        <div>
          <p className="pf-eyebrow">The world</p>
          <h2 className="bw-heading" id="hub-vision">
            The Vision
          </h2>
        </div>
        <div className="mh-world__text">
          <p>
            Euphoria {hasReleased ? "is" : "is planned as"} a serialized manga built around five warring factions,
            supernatural power systems, and the conflicts that bind them. It’s a connected universe by design: the same
            factions, characters, and lore that drive the story already power the trading card game. The manga is the
            heart of it; the cards, the map, and the merch are all windows into the same world.
          </p>
          <p>
            A professional manga takes real production: original art and character development, chapter writing and
            pacing, and the printing and fulfillment prep that turns pages into something you can hold. Community
            support is what funds that work.
          </p>
          {settingsLoaded ? <p className="pf-mission">{missionText(settings)}</p> : null}
        </div>
      </section>

      <section className="mh-section" aria-labelledby="hub-support">
        <h2 className="bw-heading" id="hub-support">
          How to Support
        </h2>
        <ul className="mh-support">
          {ks.url ? (
            <Support href={ks.url} external label="Back the Kickstarter" onClick={cta("kickstarter")}>
              The campaign funds the manga’s production.
            </Support>
          ) : (
            <Support href="#kickstarter" label="Join the Founder List" onClick={cta("founder_list")}>
              Hear first when the Kickstarter goes live.
            </Support>
          )}
          {premium.enabled ? (
            <Support to="/premium" label={`Subscribe to ${premium.name}`} onClick={cta("subscribe")}>
              Read every chapter and support the team making them.
            </Support>
          ) : null}
          <Support to="/shop" label="Support through the shop" onClick={cta("shop")}>
            Every purchase helps fund the manga, from art to printing.
          </Support>
          {amazon ? (
            <Support href={amazon} external label="EUPHORIA on Amazon" onClick={cta("amazon")}>
              Own a copy from our Amazon store.
            </Support>
          ) : null}
          <Support to="/play" label="Play the TCG beta">
            The game is live; playing and sharing it grows the universe.
          </Support>
          <Support to="/blog" label="Follow development">
            Lore, art direction and progress as the world takes shape.
          </Support>
        </ul>
      </section>

      <KickstarterSection ks={ks} />
    </div>
  );
}

// ── Heroes ───────────────────────────────────────────────────────────────────

function PrelaunchHero({ ks }: { ks: KickstarterInfo }) {
  return (
    <section className="mh-hero mh-hero--prelaunch">
      <p className="pf-eyebrow">A manga-first universe</p>
      <h1 className="bw-display">Help bring Euphoria to manga.</h1>
      <p className="bw-lede">
        Euphoria is a dark-fantasy manga universe being built in the open, through a playable trading card game,
        merch, and a founding community. Before the first chapter drops, the universe is already moving. Get in early
        and help push it to production.
      </p>
      <div className="pf-actions">
        {ks.url && ks.status !== "ended" ? (
          <a href={ks.url} className="eu-btn eu-btn--red" target="_blank" rel="noopener noreferrer" onClick={cta("kickstarter")}>
            Back EUPHORIA on Kickstarter<span className="bw-sr"> (opens in a new tab)</span>
          </a>
        ) : (
          <a href="#kickstarter" className="eu-btn eu-btn--red" onClick={cta("founder_list")}>
            Get Kickstarter Updates
          </a>
        )}
        <Link to="/play" className="eu-btn eu-btn--plain">
          Play the TCG Beta
        </Link>
      </div>
    </section>
  );
}

function FeaturedHero({ chapter, now, progress }: { chapter: ChapterRow; now: number; progress: ProgressLike | null }) {
  const label = chapterLabel(chapter.number);
  const free = isFreeNow(chapter, now);
  const state = readState(progress);
  const resumeAt = state.kind === "continue" && state.page > 1 ? state.page : null;
  const meta = [
    `Released ${formatDate(chapter.publish_at)}`,
    chapter.page_count > 0 ? `${chapter.page_count} pages` : null,
    chapter.reading_direction === "rtl" ? "Reads right to left" : null,
  ].filter(Boolean);
  return (
    <section className="mh-hero mh-feature" aria-labelledby="hub-featured-title">
      <figure className="mh-feature__plate">
        <Cover assetId={chapter.cover_asset_id} label={label} eager />
      </figure>
      <div className="mh-feature__text">
        <p className="pf-eyebrow">
          {chapter.featured ? "Featured chapter" : "Latest chapter"} · {label}
        </p>
        <h1 className="bw-display mh-feature__title" id="hub-featured-title">
          {chapter.title}
        </h1>
        <div className="pf-badges">
          {chapterBadges(chapter, now).map((b) => (
            <Badge key={b.label} tone={b.tone}>
              {b.label}
            </Badge>
          ))}
        </div>
        {chapter.summary ? <p className="bw-lede">{chapter.summary}</p> : null}
        <p className="bw-meta">{meta.join(" · ")}</p>
        <div className="pf-actions">
          <Link to={resumeAt ? `${readPath(chapter.slug)}?page=${resumeAt}` : readPath(chapter.slug)} className="eu-btn eu-btn--red">
            {resumeAt ? `Continue from page ${resumeAt}` : free ? `Read ${label} free` : `Read ${label}`}
          </Link>
          <Link to={chapterPath(chapter.slug)} className="eu-btn eu-btn--plain">
            Chapter details
          </Link>
        </div>
        <p className="mh-feature__note">
          {free
            ? "Free to read, no account needed."
            : chapter.preview_pages > 0
              ? `Premium chapter: the first ${chapter.preview_pages === 1 ? "page is" : `${chapter.preview_pages} pages are`} free to preview.`
              : "Premium chapter: subscribers read it in full."}
        </p>
      </div>
    </section>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────

/** A chapter's cover, or (until one is uploaded) an inscribed plate with its number. */
function Cover({
  assetId,
  label,
  small = false,
  eager = false,
}: {
  assetId: string | null;
  label: string;
  small?: boolean;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const src = publicMediaUrl(assetId);
  const cls = `mh-cover${small ? " mh-cover--small" : ""}`;
  if (!src || failed) {
    return (
      <div className={`${cls} mh-cover--blank`} aria-hidden="true">
        <span className="mh-cover__word">Chapter</span>
        <span className="mh-cover__num">{label.replace("Chapter ", "")}</span>
      </div>
    );
  }
  return (
    <img
      className={cls}
      src={src}
      alt=""
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

function ChapterRowItem({ chapter, now, progress }: { chapter: ChapterRow; now: number; progress: ProgressLike | null }) {
  const label = chapterLabel(chapter.number);
  const state = readState(progress);
  return (
    <Link to={chapterPath(chapter.slug)} className="mh-row">
      <Cover assetId={chapter.cover_asset_id} label={label} small />
      <span className="mh-row__body">
        <span className="mh-row__num">{label}</span>
        <span className="mh-row__title">{chapter.title}</span>
        {chapter.summary ? <span className="mh-row__summary">{chapter.summary}</span> : null}
        <span className="mh-row__meta">
          <span className="pf-badges">
            {chapterBadges(chapter, now).map((b) => (
              <Badge key={b.label} tone={b.tone}>
                {b.label}
              </Badge>
            ))}
          </span>
          <span className="bw-meta">
            {formatDate(chapter.publish_at)}
            {chapter.page_count > 0 ? ` · ${chapter.page_count} pages` : ""}
          </span>
        </span>
      </span>
      <span className="mh-row__state">
        {state.kind === "continue" ? `Page ${state.page}` : state.kind === "completed" ? "Read" : ""}
      </span>
    </Link>
  );
}

function Support({
  to,
  href,
  external = false,
  label,
  onClick,
  children,
}: {
  to?: string;
  href?: string;
  external?: boolean;
  label: string;
  onClick?: () => void;
  children: string;
}) {
  const inner = (
    <>
      <span className="mh-support__label">{label}</span>
      <span className="mh-support__blurb">{children}</span>
      {external ? <span className="bw-sr"> (opens in a new tab)</span> : null}
    </>
  );
  return (
    <li>
      {to ? (
        <Link to={to} className="mh-support__item" onClick={onClick}>
          {inner}
        </Link>
      ) : (
        <a
          href={href}
          className="mh-support__item"
          onClick={onClick}
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        >
          {inner}
        </a>
      )}
    </li>
  );
}

function KickstarterSection({ ks }: { ks: KickstarterInfo }) {
  let eyebrow = "Kickstarter · in development";
  let title = "The campaign is being built.";
  let body =
    "A Kickstarter campaign for the Euphoria manga is in development. It isn’t live yet. Add your email and you’ll know the moment it is.";
  if (ks.url && ks.status === "live") {
    eyebrow = "Kickstarter · live now";
    title = "EUPHORIA is on Kickstarter.";
    body = "The campaign is live. Backing it helps fund the manga’s production. Prefer updates by email? Join the Founder List below.";
  } else if (ks.url && ks.status === "prelaunch") {
    eyebrow = "Kickstarter · coming soon";
    title = "The campaign is almost here.";
    body = "Follow the campaign on Kickstarter to be notified at launch, or add your email below and we’ll tell you the moment it goes live.";
  } else if (ks.url && ks.status === "ended") {
    eyebrow = "Kickstarter · campaign ended";
    title = "Thank you, backers.";
    body = "The Kickstarter campaign has ended. Join the Founder List below to hear what comes next.";
  }
  return (
    <section className="mh-founders" id="kickstarter" aria-labelledby="hub-founders">
      <div>
        <p className="pf-eyebrow">{eyebrow}</p>
        <h2 className="bw-heading" id="hub-founders">
          {title}
        </h2>
        <p className="mh-founders__body">{body}</p>
        {ks.url ? (
          <p>
            <a href={ks.url} className="eu-btn eu-btn--red" target="_blank" rel="noopener noreferrer" onClick={cta("kickstarter")}>
              {ks.status === "ended" ? "View the campaign on Kickstarter" : "Back EUPHORIA on Kickstarter"}
              <span className="bw-sr"> (opens in a new tab)</span>
            </a>
          </p>
        ) : null}
      </div>
      {/* Founder List: submitting counts as a founder_list CTA click (the form itself is unchanged). */}
      <div className="mh-founders__form" onSubmitCapture={cta("founder_list")}>
        <InterestForm source="kickstarter" />
        <p className="bw-meta">
          Prefer to lurk?{" "}
          <Link to="/blog" className="bw-link">
            Follow development on the blog
          </Link>
          .
        </p>
      </div>
    </section>
  );
}
