/**
 * The Black Water Fountain homepage stage: data and pure decisions (no DOM),
 * so they can be unit-tested without a browser.
 *
 * The footage is pre-rendered in Unreal (EUPHORIA_BlackWaterFountain): a 36 s
 * awakening that ends exactly on the first frame of a seamless 12 s ambient
 * loop. The four orbs are baked into that footage, and the site adds the
 * interactive layer on top: one link per orb, placed at the orb's projected
 * position in the 16:9 frame (computed from the homepage camera, not guessed).
 */

export const FRAME_ASPECT = 16 / 9;

/** The awakening's length, and the moment its camera settles on the homepage
 *  frame (the orbs are at rest from then on, so the links can appear). */
export const AWAKENING_SECONDS = 36;
export const ARRIVAL_SECONDS = 34;

/** Give up waiting for the awakening after this long and show the rest state. */
export const INTRO_TIMEOUT_MS = 12_000;

/** The awakening plays once per browser session. */
export const SESSION_KEY = "eu-fountain-awakened";

export type OrbKey = "manga" | "shop" | "blog" | "tcg";

export interface FountainOrb {
  key: OrbKey;
  label: string;
  to: string;
  /** The orb's colour, for its hover ring and label glow. */
  color: string;
  /** Centre as a fraction of the frame (x of its width, y of its height). */
  x: number;
  y: number;
  /** Radius as a fraction of the frame width. */
  r: number;
}

/**
 * Left to right (also the tab order). Red Manga, yellow Shop, green Blog and
 * blue free TCG: the colour assignments fixed in the fountain brief. Positions
 * are the orbs' rest centres (radius 153 cm) projected through
 * BWF_CAM_03_Homepage (38 mm on a 36 x 20.25 mm filmback).
 */
export const FOUNTAIN_ORBS: readonly FountainOrb[] = [
  { key: "manga", label: "Manga", to: "/manga", color: "#ff3b2f", x: 0.2344, y: 0.6333, r: 0.0214 },
  { key: "shop", label: "Shop", to: "/shop", color: "#ffc340", x: 0.3684, y: 0.556, r: 0.0201 },
  { key: "blog", label: "Blog", to: "/blog", color: "#3dff86", x: 0.6324, y: 0.5624, r: 0.0203 },
  { key: "tcg", label: "Free TCG", to: "/play", color: "#3d8bff", x: 0.7675, y: 0.6308, r: 0.0215 },
];

export type VideoFormat = "webm" | "mp4";
export type VideoSize = "1080" | "540";
export type Clip = "awakening" | "loop";

/** VP9 WebM where the browser can play it, else the H.264 MP4 (older Safari).
 *  `canPlayType` is the bound HTMLVideoElement method. */
export function pickFormat(canPlayType: (type: string) => string): VideoFormat | null {
  if (canPlayType('video/webm; codecs="vp9"') !== "") return "webm";
  if (canPlayType("video/mp4") !== "") return "mp4";
  return null;
}

/** 1080p only when the frame is drawn at least ~1400 device pixels wide; the
 *  DPR is capped at 2 so phones (whose frame is wide but whose screens are
 *  small) stay on the light 540p files. */
export function pickSize(frameCssWidth: number, devicePixelRatio: number): VideoSize {
  return frameCssWidth * Math.min(devicePixelRatio || 1, 2) >= 1400 ? "1080" : "540";
}

export function clipUrl(base: string, clip: Clip, format: VideoFormat, size: VideoSize): string {
  return format === "mp4" ? `${base}fountain/${clip}-720.mp4` : `${base}fountain/${clip}-${size}.webm`;
}

export function clipMime(format: VideoFormat): string {
  return format === "mp4" ? "video/mp4" : "video/webm";
}

/** The still is the loop's first frame (the awakening's last), so it is also
 *  the loop's poster and the reduced-motion image. */
export function posterUrl(base: string, size: VideoSize): string {
  return `${base}fountain/poster-${size === "1080" ? "1920" : "960"}.jpg`;
}

export type Opening = "awakening" | "loop" | "still";

export interface OpeningInput {
  format: VideoFormat | null;
  reducedMotion: boolean;
  saveData: boolean;
  /** navigator.connection.effectiveType, when the browser reports it. */
  effectiveType?: string | undefined;
  /** The awakening already played in this session. */
  seen: boolean;
}

/**
 * How the stage opens. Reduced motion, Save-Data, very slow connections and
 * browsers without a usable codec get the still (the ambient loop can still be
 * started with the play control). Otherwise the awakening plays once per
 * session, and later visits open straight on the ambient loop.
 */
/** Why a visit opened the way it did (for analytics). */
export type OpeningReason = "first_visit" | "seen" | "reduced_motion" | "save_data" | "slow_network" | "no_video";

export function openingReason(input: OpeningInput): OpeningReason {
  if (input.format === null) return "no_video";
  if (input.reducedMotion) return "reduced_motion";
  if (input.saveData) return "save_data";
  if (input.effectiveType === "slow-2g" || input.effectiveType === "2g") return "slow_network";
  return input.seen ? "seen" : "first_visit";
}

export function chooseOpening(input: OpeningInput): Opening {
  if (input.format === null) return "still";
  if (input.reducedMotion || input.saveData) return "still";
  if (input.effectiveType === "slow-2g" || input.effectiveType === "2g") return "still";
  return input.seen ? "loop" : "awakening";
}

/* ---- the orbs as navigation: one active orb ------------------------------------
 * The fountain is the navigation. One orb at a time can be "active": its name
 * is revealed in the carved header, its light falls on the water and mist,
 * and (on touch screens) a second tap goes there. Three things can make an
 * orb active, and they combine in this order of precedence:
 *   hover  the mouse is over it (cleared when the mouse leaves);
 *   tap    a touch or pen tapped it once (kept until another interaction);
 *   focus  keyboard focus is on it (so moving the mouse away falls back to it).
 */
export interface OrbSelection {
  hover: OrbKey | null;
  tap: OrbKey | null;
  focus: OrbKey | null;
}

export const NO_SELECTION: OrbSelection = { hover: null, tap: null, focus: null };

export type OrbEvent =
  | { type: "hover"; key: OrbKey }
  | { type: "unhover"; key: OrbKey }
  | { type: "tap"; key: OrbKey }
  | { type: "focus"; key: OrbKey }
  | { type: "blur"; key: OrbKey }
  /** A tap on anything that is not an orb. */
  | { type: "clear" };

export function selectOrb(s: OrbSelection, e: OrbEvent): OrbSelection {
  switch (e.type) {
    case "hover":
      return s.hover === e.key ? s : { ...s, hover: e.key };
    case "unhover":
      return s.hover === e.key ? { ...s, hover: null } : s;
    case "tap":
      return s.tap === e.key ? s : { ...s, tap: e.key };
    case "focus":
      return s.focus === e.key ? s : { ...s, focus: e.key };
    case "blur":
      return s.focus === e.key ? { ...s, focus: null } : s;
    case "clear":
      return s.tap === null && s.hover === null ? s : { ...s, tap: null, hover: null };
  }
}

export function activeOrb(s: OrbSelection): OrbKey | null {
  return s.hover ?? s.tap ?? s.focus;
}

/**
 * A touch or pen tap on an orb: the first reveals it, a second on the same
 * orb goes there. There is no time window; a tap on another orb moves the
 * selection instead of navigating.
 */
export function tapAction(s: OrbSelection, key: OrbKey): "reveal" | "navigate" {
  return activeOrb(s) === key ? "navigate" : "reveal";
}

/** Pointer types that get the two-tap behaviour (no hover to preview with). */
export function isTapPointer(pointerType: string | null | undefined): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

/** Where each orb's light lands on the water: its reflection column, measured
 *  on the rest frame (BWF_AmbientLoop_12s_AfterAwakening frame 0). The column
 *  runs from about 0.87 of the frame's height to its bottom, under the orb. */
export const ORB_POOL_Y = 0.935;
