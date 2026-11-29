/**
 * Pinyin third-tone vowels the display face (Marcellus SC) does not carry.
 * The browser would draw them from another font with a detached caron; the
 * face does carry the base letters and a spacing caron, so the two are set
 * together in card.css (.ca-caron) and the name stays in one face.
 */
const CARON: Readonly<Record<string, string>> = { "ǎ": "a", "ǒ": "o", "Ǎ": "A", "Ǒ": "O" };

/**
 * A card name for display type. Names without those letters render as plain
 * text; the rest render visually composed, with the true name kept for
 * assistive technology (and for copy and find, via the hidden copy).
 */
export function CardName({ name }: { readonly name: string }) {
  const chars = Array.from(name);
  if (!chars.some((ch) => ch in CARON)) return <>{name}</>;
  return (
    <>
      <span className="bw-sr">{name}</span>
      <span aria-hidden="true">
        {chars.map((ch, i) =>
          ch in CARON ? (
            <span key={i} className="ca-caron">
              <span>{CARON[ch]}</span>
            </span>
          ) : (
            ch
          ),
        )}
      </span>
    </>
  );
}
