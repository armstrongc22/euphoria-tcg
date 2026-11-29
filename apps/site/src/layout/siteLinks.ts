/**
 * The site's destinations, shared by the interior nav, the menu sheet and the
 * footer. The four verticals follow the fountain's orbs, left to right, with
 * the orbs' approved colours (src/fountain/fountain.ts): the fountain is the
 * way in, and the nav repeats its order so it stays recognisable.
 */
import { FOUNTAIN_ORBS, type OrbKey } from "../fountain/fountain";

export interface Vertical {
  key: OrbKey;
  to: string;
  label: string;
  /** One line for the menu sheet. */
  blurb: string;
  color: string;
}

const BLURB: Record<OrbKey, string> = {
  manga: "Read the chapters",
  shop: "Wear the universe",
  blog: "Lore and development",
  tcg: "Play the card game",
};

export const VERTICALS: readonly Vertical[] = FOUNTAIN_ORBS.map((orb) => ({
  key: orb.key,
  to: orb.to,
  label: orb.label,
  blurb: BLURB[orb.key],
  color: orb.color,
}));

/** Quieter destinations, one click away. `platform` ones need the manga platform build. */
export const MORE_LINKS: ReadonlyArray<{ to: string; label: string; platform?: boolean }> = [
  { to: "/cards", label: "Cards" },
  { to: "/map", label: "World" },
  { to: "/premium", label: "Premium", platform: true },
];

/** The vertical a path belongs to, for its accent and the nav's current marker. */
export function verticalFor(pathname: string): OrbKey | null {
  if (pathname === "/manga" || pathname.startsWith("/manga/") || pathname === "/premium") return "manga";
  if (pathname === "/shop" || pathname.startsWith("/shop/")) return "shop";
  if (pathname === "/blog" || pathname.startsWith("/blog/")) return "blog";
  if (pathname === "/play" || pathname === "/cards" || pathname.startsWith("/cards/")) return "tcg";
  return null;
}
