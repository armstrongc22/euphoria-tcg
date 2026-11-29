import type { Card } from "../cards/types";
import { CardTile } from "../cards/CardTile";

interface LoreCardAsideProps {
  readonly card: Card;
  readonly onSelect: (card: Card) => void;
}

/**
 * A card called out beside the article text, like a plate in a chronicle: on
 * wide screens it hangs in the right margin next to the section it
 * illustrates, on medium screens the text wraps around it, and on phones it
 * sits between paragraphs as a captioned row. Reuses CardTile, so the art (in
 * full, uncropped), its fallback and the detail modal behave exactly like the
 * Cards page. Styles: pages/blog.css.
 */
export function LoreCardAside({ card, onSelect }: LoreCardAsideProps) {
  return (
    <aside className="bl-callout" aria-label={`Card: ${card.name}`}>
      <p className="bl-callout__label">Known Figures</p>
      <CardTile card={card} onSelect={onSelect} />
    </aside>
  );
}
