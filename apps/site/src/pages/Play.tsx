import { Link } from "react-router-dom";
import { cards, cardThumbUrl } from "@euphoria/core/cards";
import { BETA_URL } from "../beta";
import { usePageTitle } from "../usePageTitle";
import "./play.css";

const BASE = import.meta.env.BASE_URL;

/** Three Warriors from the live card pool, one per featured faction, so the art always exists. */
const SHOWCASE = (["Monk", "Sonic", "Dwarf"] as const).map(
  (faction) => cards.find((c) => c.faction === faction && c.type === "Warrior") ?? cards[0]!,
);

const STEPS: ReadonlyArray<{ title: string; line: string }> = [
  { title: "Sign up or log in", line: "A beta account takes seconds to create." },
  { title: "Choose a deck", line: "Start from a faction's starter deck, or build your own." },
  { title: "Play a full match", line: "Battle the AI on the live rules engine, win or lose." },
  { title: "Earn and collect", line: "Rewards arrive at win milestones; your collection is saved." },
];

/**
 * /play: the landing page for the free TCG. The beta itself (apps/web) is
 * bundled into the same deployment under /beta/ and runs as its own app, so
 * this page only presents it and links out with a plain anchor (a real
 * navigation, not a React Router route). Nothing here touches the game.
 */
export function Play() {
  usePageTitle("Play the Beta");
  return (
    <div className="tcg">
      <section className="tcg-hero" aria-labelledby="tcg-title">
        <div className="tcg-hero__text">
          <p className="bw-eyebrow">Free trading card game · Beta</p>
          <h1 className="bw-display" id="tcg-title">
            Play the Beta
          </h1>
          <p className="bw-lede">
            The EUPHORIA TCG is live and fully playable. Pick or build a deck from the universe's factions and play a
            complete match; your account, match history and reward progress persist.
          </p>
          <div className="tcg-hero__actions">
            <a href={BETA_URL} className="eu-btn eu-btn--blue">
              Launch the Beta
            </a>
            <Link to="/cards" className="eu-btn eu-btn--plain">
              Browse the cards
            </Link>
          </div>
          <p className="bw-meta">
            Opens the battle client in this window. Free to play; progress is saved to your EUPHORIA account.
          </p>
        </div>
        <div className="tcg-hero__fan" aria-hidden="true">
          {SHOWCASE.map((card, i) => (
            <img
              key={card.id}
              className={`tcg-card tcg-card--${i + 1}`}
              src={cardThumbUrl(card, BASE)}
              alt=""
              loading={i === 1 ? "eager" : "lazy"}
              decoding="async"
            />
          ))}
        </div>
      </section>

      <section className="tcg-steps" aria-labelledby="tcg-how">
        <h2 className="bw-heading" id="tcg-how">
          How a match begins
        </h2>
        <ol className="tcg-steps__list">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="tcg-steps__num" aria-hidden="true">
                {["I", "II", "III", "IV"][i]}
              </span>
              <span className="tcg-steps__title">{s.title}</span>
              <span className="tcg-steps__line">{s.line}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="tcg-more" aria-label="More of the universe">
        <Link to="/cards" className="tcg-more__item">
          <span className="tcg-more__label">The card archive</span>
          <span className="tcg-more__line">Every card, by faction, with its full art.</span>
        </Link>
        <Link to="/atlas" className="tcg-more__item">
          <span className="tcg-more__label">The world atlas</span>
          <span className="tcg-more__line">Where the factions live, and where they collide.</span>
        </Link>
        <Link to="/manga" className="tcg-more__item">
          <span className="tcg-more__label">The manga</span>
          <span className="tcg-more__line">The same factions and lore, chapter by chapter.</span>
        </Link>
      </section>
    </div>
  );
}
