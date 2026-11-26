/**
 * /manga with the platform on: the pre-launch support page (same spirit,
 * classes and sections as pages/Manga.tsx) plus live sections driven by real
 * data — featured chapter, latest releases, coming soon, Premium, the mission
 * message, Amazon and Kickstarter.
 *
 * With zero released chapters it reads exactly like a polished pre-launch page
 * (no empty states). `<section id="kickstarter">` always holds the Founder List
 * form: the nav links to /manga#kickstarter, and the Founder List is never
 * merged with accounts.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { InterestForm } from "../../signup/InterestForm";
import { usePageTitle } from "../../usePageTitle";
import { publicMediaUrl } from "../api";
import { usePublicSettings } from "../settings";
import { track, type TrackCta } from "../track";
import type { UpcomingChapter } from "../types";
import { Badge, Loading, chapterLabel, formatDate } from "../ui";
import { loadHubChapters, loadUpcoming } from "./hubDb";
import {
  amazonStoreUrl,
  chapterBadges,
  isFreeNow,
  kickstarterInfo,
  latestChapters,
  missionText,
  pickFeatured,
  premiumInfo,
  upcomingSorted,
  type HubChapter,
  type KickstarterInfo,
} from "./hubLogic";
import "./pages.css";

const cta = (name: TrackCta) => () => track("cta_click", { cta: name });

const PROOF: ReadonlyArray<{ to: string; label: string; blurb: string; tone: string }> = [
  { to: "/cards", label: "The Cards", blurb: "A full faction-based card archive — the universe, already designed.", tone: "blue" },
  { to: "/play", label: "The TCG Beta", blurb: "A playable game with a live rules engine. Not a mockup — real.", tone: "red" },
  { to: "/blog", label: "Development Updates", blurb: "Follow the build in the open as the world comes together.", tone: "green" },
  { to: "/map", label: "The Map", blurb: "An explorable view of the Euphoria worlds — in development.", tone: "white" },
];

const chapterPath = (slug: string) => `/manga/chapter/${encodeURIComponent(slug)}`;
const readPath = (slug: string) => `/manga/read/${encodeURIComponent(slug)}`;

export function MangaHub() {
  usePageTitle("Manga");
  const location = useLocation();
  const { settings, loaded: settingsLoaded } = usePublicSettings();
  const [chapters, setChapters] = useState<HubChapter[] | null>(null);
  const [upcoming, setUpcoming] = useState<UpcomingChapter[]>([]);

  useEffect(() => {
    let alive = true;
    void loadHubChapters().then((rows) => alive && setChapters(rows));
    void loadUpcoming().then((rows) => alive && setUpcoming(rows));
    return () => {
      alive = false;
    };
  }, []);

  // The page is lazy-loaded, so the browser's own #kickstarter jump happens
  // before the section exists. Re-apply it once the hero has settled.
  const settled = chapters !== null;
  useEffect(() => {
    if (!settled || location.hash !== "#kickstarter") return;
    document.getElementById("kickstarter")?.scrollIntoView?.({ block: "start" });
  }, [settled, location.hash]);

  const now = Date.now();
  const featured = chapters ? pickFeatured(chapters, now) : null;
  const latest = chapters ? latestChapters(chapters, 6, now) : [];
  const soon = upcomingSorted(upcoming, now).slice(0, 6);
  const premium = premiumInfo(settings);
  const ks = kickstarterInfo(settings);
  const amazon = amazonStoreUrl(settings);
  const released = latest.length > 0;

  return (
    <div className="eu-page eu-page--purple eu-manga pf-hub">
      {chapters === null ? (
        <section className="eu-manga__hero pf-hub__hero-loading" aria-busy="true">
          <p className="eu-hero__eyebrow">A manga-first universe</p>
          <Loading label="Loading the latest chapters…" />
        </section>
      ) : featured ? (
        <FeaturedHero chapter={featured} now={now} />
      ) : (
        <PrelaunchHero ks={ks} />
      )}

      {released ? (
        <section className="eu-manga__section" aria-labelledby="hub-latest">
          <div className="pf-hub__head">
            <h2 className="eu-section-title" id="hub-latest">
              Latest chapters
            </h2>
            <Link to="/manga/chapters" className="pf-hub__more">
              All chapters →
            </Link>
          </div>
          <ul className="pf-hub__grid">
            {latest.map((ch) => (
              <li key={ch.id}>
                <ChapterCard chapter={ch} now={now} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {soon.length > 0 ? (
        <section className="eu-manga__section" aria-labelledby="hub-soon">
          <h2 className="eu-section-title" id="hub-soon">
            Coming soon
          </h2>
          <ul className="pf-hub__soon">
            {soon.map((ch) => (
              <li key={ch.slug} className="pf-hub__soon-item">
                <Cover assetId={ch.cover_asset_id} label={chapterLabel(ch.number)} small />
                <div className="pf-hub__soon-text">
                  <p className="pf-hub__card-num">{chapterLabel(ch.number)}</p>
                  <p className="pf-hub__card-title">{ch.title}</p>
                  {ch.summary ? <p className="pf-hub__card-summary">{ch.summary}</p> : null}
                  <p className="pf-hub__date">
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
        <section className="eu-manga__section pf-hub__premium" aria-labelledby="hub-premium">
          {premium.enabled ? (
            <div className="pf-hub__promo">
              <p className="pf-eyebrow">Subscription</p>
              <h2 className="eu-section-title" id="hub-premium">
                {premium.name}
              </h2>
              {premium.priceLabel ? <p className="pf-hub__price">{premium.priceLabel}</p> : null}
              {premium.benefits.length > 0 ? (
                <ul className="pf-hub__benefits">
                  {premium.benefits.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              ) : null}
              <Link to="/premium" className="eu-btn eu-btn--purple" onClick={cta("subscribe")}>
                See {premium.name}
              </Link>
            </div>
          ) : (
            <div className="pf-hub__promo">
              <p className="pf-eyebrow">Subscription</p>
              <h2 className="eu-section-title" id="hub-premium">
                Premium is on the way
              </h2>
              <p className="eu-manga__body">
                A subscription for reading every EUPHORIA chapter is being prepared. Join the Founder List to hear
                first when it opens.
              </p>
              <a href="#kickstarter" className="eu-btn eu-btn--purple" onClick={cta("founder_list")}>
                Join the Founder List
              </a>
            </div>
          )}
        </section>
      ) : null}

      <section className="eu-manga__section">
        <h2 className="eu-section-title">The Vision</h2>
        <p className="eu-manga__body">
          Euphoria {released ? "is" : "is planned as"} a serialized manga built around five warring factions,
          supernatural power systems, and the conflicts that bind them. It’s a connected universe by design: the same
          factions, characters, and lore that drive the story already power the trading card game. The manga is the
          heart of it — the cards, the map, and the merch are all windows into the same world.
        </p>
      </section>

      <section className="eu-manga__section" aria-labelledby="hub-why">
        <h2 className="eu-section-title" id="hub-why">
          Why Support Matters
        </h2>
        <p className="eu-manga__body">
          A professional manga takes real production: original art and character development, chapter writing and
          pacing, and the printing and fulfillment prep that turns pages into something you can hold. Community support
          is what funds that work — and early supporters are the ones who make it possible.
        </p>
        {settingsLoaded ? <p className="pf-mission pf-hub__mission">{missionText(settings)}</p> : null}
      </section>

      <section className="eu-manga__section">
        <h2 className="eu-section-title">How to Support</h2>
        <div className="eu-cta-grid">
          {ks.url ? (
            <SupportCard href={ks.url} external tone="purple" label="Back the Kickstarter" cta="Go to Kickstarter" onClick={cta("kickstarter")}>
              The campaign funds the manga’s production. Every backer moves it forward.
            </SupportCard>
          ) : (
            <SupportCard href="#kickstarter" tone="purple" label="Join the Founder List" cta="Join the list" onClick={cta("founder_list")}>
              Be first to know when the Kickstarter goes live. Until then, every update lands on the blog.
            </SupportCard>
          )}
          {premium.enabled ? (
            <SupportCard to="/premium" tone="red" label={`Subscribe to ${premium.name}`} cta="See Premium" onClick={cta("subscribe")}>
              Read every chapter and directly support the team making them.
            </SupportCard>
          ) : null}
          <SupportCard to="/shop" tone="green" label="Support through the shop" cta="Visit the shop" onClick={cta("shop")}>
            Every purchase helps support Euphoria’s manga production and launch.
          </SupportCard>
          {amazon ? (
            <SupportCard href={amazon} external tone="white" label="Find EUPHORIA on Amazon" cta="Go to Amazon" onClick={cta("amazon")}>
              Prefer to own your copy? Get EUPHORIA from our Amazon store.
            </SupportCard>
          ) : null}
          <SupportCard to="/play" tone="red" label="Play & share the TCG beta" cta="Play the beta">
            The game is live. Playing and sharing it grows the universe the manga lives in.
          </SupportCard>
          <SupportCard to="/blog" tone="blue" label="Follow development" cta="Read the blog">
            Lore drops, art direction, and progress updates as the universe takes shape.
          </SupportCard>
        </div>
      </section>

      <KickstarterSection ks={ks} />

      <section className="eu-manga__section">
        <h2 className="eu-section-title">The Shop Supports the Manga</h2>
        <p className="eu-manga__body">
          The shop isn’t just merch — it’s fuel. Every purchase helps support Euphoria’s manga production and launch,
          from art to printing prep. Wearing the universe helps build it.
        </p>
        <Link to="/shop" className="eu-btn eu-btn--green" onClick={cta("shop")}>
          Support Through the Shop
        </Link>
      </section>

      {amazon ? (
        <section className="eu-manga__section">
          <h2 className="eu-section-title">EUPHORIA on Amazon</h2>
          <p className="eu-manga__body">Prefer to own your copy? Find EUPHORIA in our Amazon store.</p>
          <a href={amazon} className="eu-btn eu-btn--blue" target="_blank" rel="noopener noreferrer" onClick={cta("amazon")}>
            Shop EUPHORIA on Amazon<span className="pf-hub__sr"> (opens in a new tab)</span>
          </a>
        </section>
      ) : null}

      <section className="eu-manga__section">
        <h2 className="eu-section-title">The Universe Is Already Being Built</h2>
        <p className="eu-manga__body">
          This isn’t a pitch for an idea — it’s an invitation into a world that’s already in motion. Play the TCG.
          Study the factions. Support the manga.
        </p>
        <div className="eu-cta-grid eu-manga__proof">
          {PROOF.map((item) => (
            <Link key={item.label} to={item.to} className={`eu-card eu-card--${item.tone}`}>
              <span className="eu-card__label">{item.label}</span>
              <span className="eu-card__blurb">{item.blurb}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

// ── Hero ─────────────────────────────────────────────────────────────────────

function PrelaunchHero({ ks }: { ks: KickstarterInfo }) {
  return (
    <section className="eu-manga__hero">
      <p className="eu-hero__eyebrow">A manga-first universe</p>
      <h1 className="eu-manga__title">
        Help bring Euphoria <span className="eu-manga__accent">to manga</span>.
      </h1>
      <p className="eu-manga__lede">
        Euphoria is a high-contrast manga universe being built in the open — through a playable trading card game,
        merch, and a founding community. Before the first chapter drops, the universe is already moving. Get in early
        and help push it to production.
      </p>
      <div className="eu-hero__ctas">
        {ks.url && ks.status !== "ended" ? (
          <a href={ks.url} className="eu-btn eu-btn--red" target="_blank" rel="noopener noreferrer" onClick={cta("kickstarter")}>
            Back EUPHORIA on Kickstarter<span className="pf-hub__sr"> (opens in a new tab)</span>
          </a>
        ) : (
          <a href="#kickstarter" className="eu-btn eu-btn--red" onClick={cta("founder_list")}>
            Get Kickstarter Updates
          </a>
        )}
        <Link to="/shop" className="eu-btn eu-btn--blue eu-btn--ghost" onClick={cta("shop")}>
          Support Through the Shop
        </Link>
        <Link to="/play" className="eu-btn eu-btn--blue eu-btn--ghost">
          Play the TCG Beta
        </Link>
      </div>
    </section>
  );
}

function FeaturedHero({ chapter, now }: { chapter: HubChapter; now: number }) {
  const label = chapterLabel(chapter.number);
  const free = isFreeNow(chapter, now);
  return (
    <section className="eu-manga__hero pf-hub__featured" aria-labelledby="hub-featured-title">
      <div className="pf-hub__featured-cover">
        <Cover assetId={chapter.cover_asset_id} label={label} />
      </div>
      <div className="pf-hub__featured-text">
        <p className="eu-hero__eyebrow">
          {chapter.featured ? "Featured chapter" : "Latest chapter"} · {label}
        </p>
        <h1 className="eu-manga__title pf-hub__featured-title" id="hub-featured-title">
          {chapter.title}
        </h1>
        <div className="pf-badges">
          {chapterBadges(chapter, now).map((b) => (
            <Badge key={b.label} tone={b.tone}>
              {b.label}
            </Badge>
          ))}
        </div>
        {chapter.summary ? <p className="eu-manga__lede pf-hub__featured-lede">{chapter.summary}</p> : null}
        <div className="eu-hero__ctas">
          <Link to={readPath(chapter.slug)} className="eu-btn eu-btn--red">
            {free ? `Read ${label} free` : `Read ${label}`}
          </Link>
          <Link to={chapterPath(chapter.slug)} className="eu-btn eu-btn--blue eu-btn--ghost">
            Chapter details
          </Link>
        </div>
        <p className="pf-hub__hero-note">
          {free
            ? "Free to read, no account needed."
            : chapter.preview_pages > 0
              ? `Premium chapter: the first ${chapter.preview_pages === 1 ? "page is" : `${chapter.preview_pages} pages are`} free to preview.`
              : "Premium chapter: subscribers read it in full."}{" "}
          <Link to="/manga/chapters">Browse all chapters →</Link>
        </p>
      </div>
    </section>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function Cover({ assetId, label, small = false }: { assetId: string | null; label: string; small?: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = publicMediaUrl(assetId);
  const cls = `pf-hub__cover${small ? " pf-hub__cover--small" : ""}`;
  if (!src || failed) {
    return (
      <div className={`${cls} pf-hub__cover--blank`} aria-hidden="true">
        <span>{label.replace("Chapter ", "")}</span>
      </div>
    );
  }
  return (
    <img
      className={cls}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

function ChapterCard({ chapter, now }: { chapter: HubChapter; now: number }) {
  const label = chapterLabel(chapter.number);
  return (
    <Link to={chapterPath(chapter.slug)} className="pf-hub__card">
      <Cover assetId={chapter.cover_asset_id} label={label} />
      <span className="pf-hub__card-body">
        <span className="pf-hub__card-num">{label}</span>
        <span className="pf-hub__card-title">{chapter.title}</span>
        <span className="pf-badges">
          {chapterBadges(chapter, now).map((b) => (
            <Badge key={b.label} tone={b.tone}>
              {b.label}
            </Badge>
          ))}
        </span>
      </span>
    </Link>
  );
}

function SupportCard({
  to,
  href,
  external = false,
  tone,
  label,
  cta: ctaText,
  onClick,
  children,
}: {
  to?: string;
  href?: string;
  external?: boolean;
  tone: string;
  label: string;
  cta: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const inner = (
    <>
      <span className="eu-card__label">{label}</span>
      <span className="eu-card__blurb">{children}</span>
      <span className="eu-manga__card-cta">
        {ctaText} →{external ? <span className="pf-hub__sr"> (opens in a new tab)</span> : null}
      </span>
    </>
  );
  const className = `eu-card eu-card--${tone}`;
  if (to) {
    return (
      <Link to={to} className={className} onClick={onClick}>
        {inner}
      </Link>
    );
  }
  return (
    <a
      href={href}
      className={className}
      onClick={onClick}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {inner}
    </a>
  );
}

function KickstarterSection({ ks }: { ks: KickstarterInfo }) {
  let eyebrow = "Kickstarter — in development";
  let title = "The campaign is being built.";
  let body =
    "A Kickstarter campaign for the Euphoria manga is in development. It isn’t live yet — this is the place to get in before it is. Add your email and you’ll know the moment it goes live.";
  if (ks.url && ks.status === "live") {
    eyebrow = "Kickstarter — live now";
    title = "EUPHORIA is on Kickstarter.";
    body = "The campaign is live. Backing it helps fund the manga’s production. Prefer updates by email? Join the Founder List below.";
  } else if (ks.url && ks.status === "prelaunch") {
    eyebrow = "Kickstarter — coming soon";
    title = "The campaign is almost here.";
    body = "Follow the campaign on Kickstarter to be notified at launch, or add your email below and we’ll tell you the moment it goes live.";
  } else if (ks.url && ks.status === "ended") {
    eyebrow = "Kickstarter — campaign ended";
    title = "Thank you, backers.";
    body = "The Kickstarter campaign has ended. Join the Founder List below to hear what comes next.";
  }
  return (
    <section className="eu-manga__kickstarter" id="kickstarter">
      <p className="eu-manga__ks-eyebrow">{eyebrow}</p>
      <h2 className="eu-manga__ks-title">{title}</h2>
      <p className="eu-manga__body">{body}</p>
      {ks.url ? (
        <p className="pf-hub__ks-cta">
          <a href={ks.url} className="eu-btn eu-btn--red" target="_blank" rel="noopener noreferrer" onClick={cta("kickstarter")}>
            {ks.status === "ended" ? "View the campaign on Kickstarter" : "Back EUPHORIA on Kickstarter"}
            <span className="pf-hub__sr"> (opens in a new tab)</span>
          </a>
        </p>
      ) : null}
      {/* Founder List: submitting counts as a founder_list CTA click (the form itself is unchanged). */}
      <div onSubmitCapture={cta("founder_list")}>
        <InterestForm source="kickstarter" />
      </div>
      <p className="eu-manga__ks-secondary">
        Prefer to lurk? <Link to="/blog">Follow development on the blog →</Link>
      </p>
    </section>
  );
}
