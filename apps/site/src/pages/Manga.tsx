import { Link } from "react-router-dom";
import { InterestForm } from "../signup/InterestForm";
import { usePageTitle } from "../usePageTitle";
import { EXTERNAL_LINKS } from "../siteConfig";
import "./manga.css";

const BASE = import.meta.env.BASE_URL;

const SUPPORT: ReadonlyArray<{ to: string; label: string; blurb: string }> = [
  {
    to: "#kickstarter",
    label: "Join the Founder List",
    blurb: "Be first to know when the Kickstarter goes live. Until then, every update lands on the blog.",
  },
  {
    to: "/shop",
    label: "Support through the shop",
    blurb: "Every purchase helps fund the manga's production, from art to printing.",
  },
  {
    to: "/play",
    label: "Play and share the TCG beta",
    blurb: "The game is live. Playing and sharing it grows the universe the manga lives in.",
  },
  {
    to: "/blog",
    label: "Follow development",
    blurb: "Lore, art direction and progress as the universe takes shape.",
  },
];

const PROOF: ReadonlyArray<{ to: string; label: string; blurb: string }> = [
  { to: "/cards", label: "The cards", blurb: "A full faction-based card archive: the universe, already designed." },
  { to: "/play", label: "The TCG beta", blurb: "A playable game with a live rules engine. Not a mock-up." },
  { to: "/blog", label: "Development updates", blurb: "The build, followed in the open as the world comes together." },
  { to: "/atlas", label: "The world atlas", blurb: "The EUPHORIA world in 3D, with a vintage map of every place." },
];

/**
 * /manga before the reader launches: the manga is in production, and this page
 * says so plainly. It never presents chapters as readable and claims no dates,
 * prices or names; it gathers the Founder List (Kickstarter interest) and points
 * to the shop, the TCG and the blog. When a WEBTOON link is configured
 * (VITE_WEBTOON_URL) it is offered alongside. The plate is the carved MANGA
 * from the fountain's header.
 */
export function Manga() {
  usePageTitle("Manga");
  const webtoon = EXTERNAL_LINKS.find((l) => l.key === "webtoon");
  return (
    <div className="mc">
      <section className="mc-hero" aria-labelledby="manga-title">
        <figure className="mc-hero__plate">
          <img
            src={`${BASE}fountain/title/manga-glow-1200.jpg`}
            srcSet={`${BASE}fountain/title/manga-glow-1200.jpg 1200w, ${BASE}fountain/title/manga-glow-2400.jpg 2400w`}
            sizes="(min-width: 900px) 30rem, 90vw"
            width={1200}
            height={320}
            alt=""
          />
          <figcaption className="mc-hero__status">In production</figcaption>
        </figure>
        <div className="mc-hero__text">
          <p className="bw-eyebrow">A manga-first universe</p>
          <h1 id="manga-title" className="bw-display">
            Help bring EUPHORIA to manga.
          </h1>
          <p className="bw-lede">
            EUPHORIA is a high-contrast manga universe being built in the open, through a playable trading card
            game, merch and a founding community. Before the first chapter arrives, the universe is already moving.
            Get in early and help push it to production.
          </p>
          <div className="mc-hero__actions">
            <a href="#kickstarter" className="eu-btn">
              Join the Founder List
            </a>
            {webtoon !== undefined ? (
              <a href={webtoon.href} className="eu-btn eu-btn--ghost" rel="noopener" target="_blank">
                Read on WEBTOON<span className="bw-sr"> (opens in a new tab)</span>
              </a>
            ) : (
              <Link to="/shop" className="eu-btn eu-btn--ghost">
                Support through the shop
              </Link>
            )}
          </div>
        </div>
      </section>

      <section className="mc-world" aria-labelledby="manga-vision">
        <div>
          <p className="bw-eyebrow">The world</p>
          <h2 id="manga-vision" className="bw-heading">
            The vision
          </h2>
        </div>
        <div className="mc-world__text">
          <p>
            EUPHORIA is planned as a serialized manga built around five warring factions, supernatural power systems
            and the conflicts that bind them. It is a connected universe by design: the same factions, characters
            and lore that drive the story already power the trading card game. The manga is the heart of it; the
            cards, the map and the merch are all windows into the same world.
          </p>
          <p>
            A professional manga takes real production: original art and character development, chapter writing and
            pacing, and the printing and fulfilment that turn pages into something you can hold. Community support is
            what funds that work and gets the first chapters made, and early supporters are the ones who make it
            possible.
          </p>
        </div>
      </section>

      <section className="mc-section" aria-labelledby="manga-support">
        <h2 id="manga-support" className="bw-heading">
          How to support
        </h2>
        <ul className="mc-list">
          {SUPPORT.map((item) => (
            <li key={item.label}>
              {item.to.startsWith("#") ? (
                <a href={item.to} className="mc-list__item">
                  <span className="mc-list__label">{item.label}</span>
                  <span className="mc-list__blurb">{item.blurb}</span>
                </a>
              ) : (
                <Link to={item.to} className="mc-list__item">
                  <span className="mc-list__label">{item.label}</span>
                  <span className="mc-list__blurb">{item.blurb}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="mc-founders" id="kickstarter" aria-labelledby="manga-founders">
        <div className="mc-founders__body">
          <p className="bw-eyebrow">Kickstarter · in development</p>
          <h2 id="manga-founders" className="bw-heading">
            The campaign is being built.
          </h2>
          <p>
            A Kickstarter campaign for the EUPHORIA manga is in development. It isn't live yet; this is the place to
            get in before it is. Add your email and you'll know the moment it goes live.
          </p>
          <p className="mc-founders__alt">
            Prefer to lurk? <Link to="/blog">Follow development on the blog</Link>.
          </p>
        </div>
        <div className="mc-founders__form">
          <InterestForm source="kickstarter" submitLabel="Join the Founder List" />
        </div>
      </section>

      <section className="mc-section" aria-labelledby="manga-built">
        <h2 id="manga-built" className="bw-heading">
          The universe is already being built
        </h2>
        <p className="mc-section__lede">
          This isn't a pitch for an idea; it's an invitation into a world that's already in motion. Play the TCG.
          Study the factions. Support the manga.
        </p>
        <ul className="mc-list mc-list--four">
          {PROOF.map((item) => (
            <li key={item.label}>
              <Link to={item.to} className="mc-list__item">
                <span className="mc-list__label">{item.label}</span>
                <span className="mc-list__blurb">{item.blurb}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
