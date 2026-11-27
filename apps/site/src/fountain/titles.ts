/**
 * The hero title: EUPHORIA cut into the darkness above the fountain by
 * rudimentary hands, the cut glowing from within in silver to pearl. It is a
 * Cycles render (EUPHORIA_BlackWaterFountain/scripts/title/ct_carve.py) of
 * Cinzel Decorative, carved, in three layers:
 *
 *   glow    the glowing inscription and the stone its light catches (black elsewhere)
 *   rake-l  no glow: a low light from the lower left over the stone around it
 *   rake-r  the same from the lower right
 *
 * All are black outside their light, so they are screened onto the footage.
 */
export type TitleLayer = "glow" | "rake-l" | "rake-r";

/** The word as read aloud (the image's alt text). */
export const TITLE_TEXT = "Euphoria";
/** The renders' size (the glow comes at full and half width; the rake
 *  layers, soft by nature, at half only). */
export const TITLE_RENDER = { width: 2400, height: 640 } as const;
/** How wide the title image shows (fountain-title.css): 45% of the frame on
 *  landscape screens; on portrait ones about 88% of the screen. */
export const TITLE_SIZES = "(max-aspect-ratio: 1/1) 88vw, 45vw";

export function titleImage(base: string, layer: TitleLayer, width: 1200 | 2400): string {
  return `${base}fountain/title/${layer}-${width}.jpg`;
}
