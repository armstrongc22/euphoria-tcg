import { useEffect, useId, useRef } from "react";
import { cardImageUrl, cardThumbUrl } from "@euphoria/core/cards";
import type { Card } from "./types";
import { CardName } from "./CardName";
import { useDialogFocus } from "./useDialogFocus";
import "./card.css";

const base = import.meta.env.BASE_URL;

interface CardDetailModalProps {
  readonly card: Card;
  readonly onClose: () => void;
}

/**
 * A card seen whole: the full-size art beside its name, numbers and rules
 * text. Closes on the backdrop, the × button or Escape; focus moves to the
 * close button, stays inside the dialog, and returns to the card that opened
 * it. The page behind stops scrolling while it is open.
 */
export function CardDetailModal({ card, onClose }: CardDetailModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useDialogFocus(panelRef, closeRef, onClose);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  return (
    <div className="ca-modal" onClick={onClose}>
      <div
        ref={panelRef}
        className="ca-modal__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <button ref={closeRef} type="button" className="ca-modal__close" onClick={onClose} aria-label="Close">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M5 5l14 14M19 5L5 19" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        <div className="ca-modal__art">
          {/* The multi-MB source art, over its thumbnail so the card shows at
              once and sharpens when the full image arrives. */}
          <img
            src={cardImageUrl(card, base)}
            alt={card.name}
            width={1024}
            height={1536}
            decoding="async"
            style={{ backgroundImage: `url("${cardThumbUrl(card, base)}")` }}
          />
        </div>

        <div className="ca-modal__body">
          <p className="bw-eyebrow">
            {card.faction} · {card.type}
          </p>
          <h2 className="bw-title ca-modal__name" id={titleId}>
            <CardName name={card.name} />
          </h2>
          {card.subtype !== undefined && card.subtype.length > 0 && (
            <p className="ca-modal__subtype">{card.subtype}</p>
          )}

          <dl className="ca-modal__stats">
            <div>
              <dt>Cost</dt>
              <dd>
                <span aria-hidden="true">◆ </span>
                {card.cost} Spirit
              </dd>
            </div>
            {card.attack !== undefined && (
              <div>
                <dt>Attack</dt>
                <dd>{card.attack}</dd>
              </div>
            )}
            {card.health !== undefined && (
              <div>
                <dt>Health</dt>
                <dd>{card.health}</dd>
              </div>
            )}
            <div>
              <dt>Rarity</dt>
              <dd>{card.rarity}</dd>
            </div>
          </dl>

          <div className="ca-modal__rules">
            <p className="ca-modal__label">Rules text</p>
            {card.effectText.length > 0 ? (
              <p className="ca-modal__effect">{card.effectText}</p>
            ) : (
              <p className="ca-modal__effect ca-modal__effect--none">No rules text.</p>
            )}
          </div>

          <p className="ca-modal__own" title="Collection tracking coming soon">
            <span aria-hidden="true">◇ </span>Ownership tracking: collection sync is coming soon.
          </p>
        </div>
      </div>
    </div>
  );
}
