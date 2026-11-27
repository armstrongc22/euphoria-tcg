/**
 * The hero title's typography treatments, under comparison before one is
 * chosen. Each is the word EUPHORIA carved into the darkness above the
 * fountain (fountain-title.css); they differ in typeface, case and tracking.
 * The fonts are self-hosted (apps/site/src/fonts, SIL OFL 1.1), and a browser
 * downloads only the face in use.
 *
 * While comparing, a small picker on the stage switches between them (dev
 * server, or any build with ?titles in the URL). ?title=<key> selects one
 * directly.
 */
export const TITLE_TREATMENTS = [
  // Cinzel Decorative draws ornamental forms for UPPERCASE letters and plain
  // Roman capitals for lowercase ones, so the case picks the ornament: only
  // the curled U and the tailed A, bookending the word.
  { key: "cinzel", label: "Cinzel Decorative", short: "Cinzel", text: "eUphoriA" },
  { key: "cormorant", label: "Cormorant Garamond", short: "Cormorant", text: "EUPHORIA" },
  // The SC faces set lowercase as small capitals under a full-size initial.
  { key: "almendra", label: "Almendra SC", short: "Almendra", text: "Euphoria" },
  { key: "marcellus", label: "Marcellus SC", short: "Marcellus", text: "Euphoria" },
] as const;

export type TitleKey = (typeof TITLE_TREATMENTS)[number]["key"];

export const DEFAULT_TITLE: TitleKey = "cinzel";
export const TITLE_STORAGE_KEY = "eu-fountain-title";
/** The word as read aloud. Each treatment sets its own visible case. */
export const TITLE_TEXT = "Euphoria";

export function titleText(key: TitleKey): string {
  return TITLE_TREATMENTS.find((t) => t.key === key)?.text ?? TITLE_TEXT;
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
