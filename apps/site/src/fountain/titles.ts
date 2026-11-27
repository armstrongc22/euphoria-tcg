/**
 * The hero title: EUPHORIA cut into the darkness above the fountain by
 * rudimentary hands, the cut glowing from within in silver to pearl. Each
 * treatment is a Cycles render (EUPHORIA_BlackWaterFountain/scripts/title/
 * ct_carve.py) of one typeface carved the same way, in three layers:
 *
 *   glow    the glowing inscription and the stone its light catches (black elsewhere)
 *   rake-l  no glow: a low light from the lower left over the stone around it
 *   rake-r  the same from the lower right
 *
 * All are black outside their light, so they are screened onto the footage.
 * While comparing, a small picker on the stage switches treatments (dev
 * server, or any build with ?titles in the URL); ?title=<key> selects one.
 */
export const TITLE_TREATMENTS = [
  { key: "marcellus", label: "Marcellus SC", short: "Marcellus" },
  { key: "cinzel", label: "Cinzel Decorative", short: "Cinzel" },
  { key: "cormorant", label: "Cormorant Garamond", short: "Cormorant" },
  { key: "almendra", label: "Almendra SC", short: "Almendra" },
] as const;

export type TitleKey = (typeof TITLE_TREATMENTS)[number]["key"];
export type TitleLayer = "glow" | "rake-l" | "rake-r";

export const DEFAULT_TITLE: TitleKey = "marcellus";
export const TITLE_STORAGE_KEY = "eu-fountain-title";
/** The word as read aloud (the image's alt text). */
export const TITLE_TEXT = "Euphoria";
/** The renders' size (the glow comes at full and half width; the rake
 *  layers, soft by nature, at half only). */
export const TITLE_RENDER = { width: 2400, height: 640 } as const;
/** How wide the title image shows (fountain-title.css): 45% of the frame on
 *  landscape screens; on portrait ones about 88% of the screen. */
export const TITLE_SIZES = "(max-aspect-ratio: 1/1) 88vw, 45vw";

export function titleImage(base: string, key: TitleKey, layer: TitleLayer, width: 1200 | 2400): string {
  return `${base}fountain/title/${key}-${layer}-${width}.jpg`;
}

export function isTitleKey(value: unknown): value is TitleKey {
  return TITLE_TREATMENTS.some((t) => t.key === value);
}

/** ?title= wins, then the comparison picker's remembered choice, then the default. */
export function pickTitle(search: string, stored: string | null): TitleKey {
  const fromUrl = new URLSearchParams(search).get("title");
  if (isTitleKey(fromUrl)) return fromUrl;
  if (isTitleKey(stored)) return stored;
  return DEFAULT_TITLE;
}

/** The picker shows on the dev server, or on any build opened with ?titles. */
export function showTitlePicker(search: string, dev: boolean): boolean {
  return dev || new URLSearchParams(search).has("titles");
}
