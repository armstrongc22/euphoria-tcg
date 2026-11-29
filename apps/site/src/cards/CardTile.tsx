import { cardImageUrl, cardThumbUrl } from "@euphoria/core/cards";
import type { Card } from "./types";
import { CardName } from "./CardName";
import "./card.css";

const base = import.meta.env.BASE_URL;

/** The web thumbnails are all 420 × 630: the card's own 2:3 proportion. */
const THUMB_W = 420;
const THUMB_H = 630;

interface CardTileProps {
  readonly card: Card;
  readonly onSelect: (card: Card) => void;
}

/**
 * One card in a gallery: the whole art at the card's own proportion, its name
 * and line beneath. Opens the detail dialog. The blog's card callouts use it
 * too, so art, fallback and dialog behave the same everywhere.
 */
export function CardTile({ card, onSelect }: CardTileProps) {
  return (
    <button
      type="button"
      className="ca-tile"
      onClick={() => onSelect(card)}
      aria-label={`${card.name} — ${card.faction} ${card.type}`}
    >
      <span className="ca-tile__art">
        {/* Grid tiles load the ~80KB web-optimized thumb, not the multi-MB
            source PNG; the detail dialog keeps the full-size art. */}
        <img
          src={cardThumbUrl(card, base)}
          alt={card.name}
          width={THUMB_W}
          height={THUMB_H}
          loading="lazy"
          decoding="async"
          onError={(e) => {
            // Thumb missing → fall back to the full art (once).
            const img = e.currentTarget;
            const full = cardImageUrl(card, base);
            if (img.src !== full) img.src = full;
          }}
        />
      </span>
      <span className="ca-tile__meta">
        <span className="ca-tile__name">
          <CardName name={card.name} />
        </span>
        <span className="ca-tile__sub">
          <span>
            {card.faction} · {card.type} · ◆{card.cost}
          </span>
          {/* Ownership isn't wired into the public site yet (no auth here): a
              quiet mark notes that collection tracking is coming. It keeps the
              eu-tile__own name, by which the blog's callouts hide it. */}
          <span className="ca-tile__own eu-tile__own" title="Collection tracking coming soon" aria-hidden="true">
            ◇
          </span>
        </span>
      </span>
    </button>
  );
}
