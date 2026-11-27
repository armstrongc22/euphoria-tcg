import type { OrbKey } from "./fountain";

/**
 * The hero header: words cut into the darkness above the fountain by
 * rudimentary hands, each cut glowing from within in silver to pearl. Every
 * word is a Cycles render (EUPHORIA_BlackWaterFountain/scripts/title/
 * ct_carve.py) of Cinzel Decorative, carved the same way, at the same letter
 * size and on the same plate, so they crossfade in place:
 *
 *   EUPHORIA  the default: glow, plus two "rake" lights that drift over the
 *             stone around it (rake-l, rake-r)
 *   MANGA, SHOP, BLOG, FREE TCG
 *             each orb's destination: glow, plus "edge", the light from below
 *             (where the orbs are) on the cut's walls and lip, as a white PNG
 *             with that light as alpha, tinted on the site with the orb's colour
 *
 * Everything is black outside its light, so it is screened onto the footage.
 */
export type TitleWord = "euphoria" | OrbKey;
export type TitleLayer = "glow" | "rake-l" | "rake-r" | "edge";

/** The page's heading, as read aloud (the EUPHORIA image's alt text). */
export const TITLE_TEXT = "Euphoria";
/** The renders' size (the glow comes at full and half width; the rake and
 *  edge layers, soft by nature, at half only). */
export const TITLE_RENDER = { width: 2400, height: 640 } as const;
/** How wide the title image shows (fountain-title.css): 45% of the frame on
 *  landscape screens; on portrait ones about 88% of the screen. */
export const TITLE_SIZES = "(max-aspect-ratio: 1/1) 88vw, 45vw";

export function titleImage(base: string, word: TitleWord, layer: TitleLayer, width: 1200 | 2400): string {
  return `${base}fountain/title/${word}-${layer}-${width}.${layer === "edge" ? "png" : "jpg"}`;
}
