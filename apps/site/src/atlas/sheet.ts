/**
 * The vintage map: the ancient-style sheet the Living Atlas draws (its scripts/map2d), copied to
 * public/living-atlas/vintage/ by its web_03_site_bundle.py. The sheet's geometry, the view's arithmetic and the
 * gazetteer, with no React and no DOM, so all of it is unit-testable.
 */
import { STARTER_MARKERS, type MapMarker } from "../map/markers";

/** The sheet in pixels: the atlas's 1282 x 1632 canvas at 3 px per map pixel (its exports/map2d/layout.json). */
export const SHEET_W = 3846;
export const SHEET_H = 4896;
/** Width of the lighter copy shown first. The full sheet loads only once the view would enlarge this one. */
export const PREVIEW_W = 1600;
/** The closest view: 2 screen px per sheet px. */
export const MAX_ZOOM = 2;
const SCALE = 3;
const ORIGIN = 80; // layout.json map_origin_px: the map's corner on the canvas, inside the frame

/** A map pixel (the markers' coordinates) on the sheet. */
export function sheetPoint(x: number, y: number): [number, number] {
  return [(x + ORIGIN) * SCALE, (y + ORIGIN) * SCALE];
}

/** The sheet's placement on screen: scale k, then the top-left corner at (tx, ty). */
export interface SheetView {
  readonly k: number;
  readonly tx: number;
  readonly ty: number;
}

/** The scale that shows the whole sheet in a w x h viewport. */
export function fitZoom(w: number, h: number): number {
  return Math.min(w / SHEET_W, h / SHEET_H);
}

/** Keep the sheet in view: between the whole sheet and MAX_ZOOM, centred on an axis it doesn't fill. */
export function clampView(v: SheetView, w: number, h: number): SheetView {
  const k = Math.min(Math.max(v.k, fitZoom(w, h)), MAX_ZOOM);
  const sw = SHEET_W * k;
  const sh = SHEET_H * k;
  return {
    k,
    tx: sw <= w ? (w - sw) / 2 : Math.min(0, Math.max(w - sw, v.tx)),
    ty: sh <= h ? (h - sh) / 2 : Math.min(0, Math.max(h - sh, v.ty)),
  };
}

/** Zoom by f about the screen point (cx, cy), which stays where it is. */
export function zoomAbout(v: SheetView, f: number, cx: number, cy: number, w: number, h: number): SheetView {
  const k = Math.min(Math.max(v.k * f, fitZoom(w, h)), MAX_ZOOM);
  return clampView({ k, tx: cx - (cx - v.tx) * (k / v.k), ty: cy - (cy - v.ty) * (k / v.k) }, w, h);
}

/** The view centred on a sheet point at scale k. */
export function viewOn(px: number, py: number, k: number, w: number, h: number): SheetView {
  return clampView({ k, tx: w / 2 - px * k, ty: h / 2 - py * k }, w, h);
}

/** Whether the lighter copy would be enlarged on this screen, so the full sheet (about 2 MB) is worth loading. */
export function needsFullSheet(k: number, devicePixelRatio: number): boolean {
  return k * devicePixelRatio > (PREVIEW_W / SHEET_W) * 1.05;
}

/** A name in the gazetteer: a marker, or a region the sheet letters without a marker of its own. */
export interface AtlasPlace {
  /** The marker's id (the 3D atlas knows the same ids), or the lettered region's slug. */
  readonly id: string;
  readonly name: string;
  /** As shown: the marker's type, capitalised ("Criminal location"), or "Region". */
  readonly kind: string;
  /** Map pixels, as the markers. */
  readonly x: number;
  readonly y: number;
  readonly territory: string;
  readonly description: string;
  /** A region: the view flies out wider, and the card lists the places in it. */
  readonly region: boolean;
  /** Whether the 3D atlas has it (every marker; not the lettered regions). */
  readonly in3d: boolean;
}

/**
 * Regions the sheet letters without a marker (the atlas's map2d.js EXTRA_REGIONS, at the same points). Oko Desert,
 * Monk Nation and Sonic Nation were read from the markers' territories; Dwarf Nation and Surfer Nation are the
 * owner's (2026-12-04): "the Surfer nation being by Alta and Marina and the Dwarf Nation in mountain region with Musa".
 */
export const LETTERED_REGIONS: ReadonlyArray<{ readonly name: string; readonly x: number; readonly y: number }> = [
  { name: "Oko Desert", x: 690, y: 412 },
  { name: "Monk Nation", x: 246, y: 655 },
  { name: "Sonic Nation", x: 948, y: 955 },
  { name: "Dwarf Nation", x: 745, y: 686 },
  { name: "Surfer Nation", x: 102, y: 771 },
];

/** Markers the sheet letters as regions rather than signs (map2d.js REGIONS). */
const REGION_IDS: ReadonlySet<string> = new Set(["basalt-shelf", "aldebaran-territory", "green-corridor", "euphrates-territory", "oko-forest"]);

function fromMarker(m: MapMarker): AtlasPlace {
  return {
    id: m.id,
    name: m.name,
    kind: m.type.charAt(0).toUpperCase() + m.type.slice(1),
    x: m.x,
    y: m.y,
    territory: m.territory === m.name ? "" : m.territory,
    description: m.description,
    region: REGION_IDS.has(m.id),
    in3d: true,
  };
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Every name in the gazetteer, A to Z. */
export const ATLAS_PLACES: readonly AtlasPlace[] = [
  ...STARTER_MARKERS.map(fromMarker),
  ...LETTERED_REGIONS.map(
    (r): AtlasPlace => ({ id: slug(r.name), name: r.name, kind: "Region", x: r.x, y: r.y, territory: "", description: "", region: true, in3d: false }),
  ),
].sort((a, b) => a.name.localeCompare(b.name));

export function placeById(id: string): AtlasPlace | undefined {
  return ATLAS_PLACES.find((p) => p.id === id);
}

/** The places whose territory a region is (Dwarf Nation: Musa, Errongi, ...), A to Z. */
export function placesIn(region: AtlasPlace): AtlasPlace[] {
  if (!region.region) return [];
  return ATLAS_PLACES.filter((p) => p.id !== region.id && p.territory === region.name);
}

/** The gazetteer's search: a name or kind containing the query, ignoring case. */
export function findPlaces(query: string, places: readonly AtlasPlace[] = ATLAS_PLACES): AtlasPlace[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...places];
  return places.filter((p) => p.name.toLowerCase().includes(q) || p.kind.toLowerCase().includes(q));
}
