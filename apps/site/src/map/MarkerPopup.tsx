import { useRef } from "react";
import { factionColor, type MapMarker } from "./markers";
import { MarkerGlyph } from "./MarkerGlyph";
import { useDialogFocus } from "../cards/useDialogFocus";

interface MarkerPopupProps {
  readonly marker: MapMarker;
  readonly onClose: () => void;
}

/**
 * Read-only lore card shown to normal visitors when they choose a map marker
 * (on the 2D plate or a 3D beacon). No edit/delete controls — those only exist
 * in notation mode. An entry in the atlas: the kind of place, its name beside
 * its marker symbol, then its tags, territory, factions and lore. Faction
 * chips use the map's own faction colours. Closes on the backdrop, × or
 * Escape; focus moves in, stays in, and returns when it closes.
 */
export function MarkerPopup({ marker, onClose }: MarkerPopupProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(panelRef, closeRef, onClose);

  const lead = marker.factionAffinity[0];

  return (
    <div className="eu-map-dialog" onClick={onClose}>
      <div
        ref={panelRef}
        className="eu-map-dialog__panel eu-map-popup"
        role="dialog"
        aria-modal="true"
        aria-label={marker.name}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          ref={closeRef}
          type="button"
          className="eu-map-dialog__close"
          onClick={onClose}
          aria-label="Close"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M5 5l14 14M19 5L5 19" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        <p className="eu-map-popup__type">{marker.type}</p>
        <h2 className="eu-map-popup__name">
          <span
            className="eu-map-popup__glyph"
            style={
              {
                ...(lead !== undefined
                  ? { ["--faction"]: factionColor(lead) }
                  : {}),
              } as React.CSSProperties
            }
          >
            <MarkerGlyph symbol={marker.markerSymbol} />
          </span>
          {marker.name}
        </h2>

        {marker.tags.length > 0 && (
          <div className="eu-map-popup__row eu-map-popup__taglist">
            {marker.tags.map((t) => (
              <span key={t} className="eu-map-tag">
                {t}
              </span>
            ))}
          </div>
        )}

        <div className="eu-map-popup__row">
          {marker.territory.length > 0 && (
            <span className="eu-map-label">{marker.territory}</span>
          )}
          {marker.factionAffinity.map((f) => (
            <span
              key={f}
              className="eu-map-faction-chip"
              style={{ ["--faction"]: factionColor(f) } as React.CSSProperties}
            >
              <span className="eu-map-faction-chip__dot" />
              {f}
            </span>
          ))}
          <span className="eu-map-label eu-map-popup__spoiler">
            Spoiler level {marker.spoilerLevel}
          </span>
        </div>

        {marker.description.length > 0 ? (
          <p className="eu-map-popup__lore">{marker.description}</p>
        ) : (
          <p className="eu-map-popup__lore eu-map-popup__lore--none">
            No lore recorded yet.
          </p>
        )}

        <RelatedChips label="Characters" items={marker.relatedCharacters} />
        <RelatedChips label="Arcs" items={marker.relatedArcs} />
        <RelatedChips label="Cards" items={marker.relatedCards} />

        {marker.relatedLinks !== undefined && marker.relatedLinks.length > 0 && (
          <div className="eu-map-related">
            <span className="eu-map-related__label">Links</span>
            <div className="eu-map-related__items">
              {marker.relatedLinks.map((l) => (
                <a
                  key={`${l.label}-${l.url}`}
                  className="eu-map-related__link"
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {l.label} ↗
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** One row of related-lore chips, rendered only when there are items. */
function RelatedChips({
  label,
  items,
}: {
  readonly label: string;
  readonly items?: readonly string[];
}) {
  if (items === undefined || items.length === 0) return null;
  return (
    <div className="eu-map-related">
      <span className="eu-map-related__label">{label}</span>
      <div className="eu-map-related__items">
        {items.map((it) => (
          <span key={it} className="eu-map-label">
            {it}
          </span>
        ))}
      </div>
    </div>
  );
}
