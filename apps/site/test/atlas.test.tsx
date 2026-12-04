/**
 * @vitest-environment jsdom
 *
 * The world atlas (/atlas, /atlas/vintage), which replaced /map: the vintage sheet's geometry and gazetteer, the 3D
 * atlas's frame, the switch between the two views, and the old address's redirect. A real React root inside a memory
 * router built from the site's own routes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { routes } from "../src/routes";
import { STARTER_MARKERS } from "../src/map/markers";
import {
  ATLAS_PLACES,
  MAX_ZOOM,
  SHEET_H,
  SHEET_W,
  clampView,
  findPlaces,
  fitZoom,
  needsFullSheet,
  placeById,
  placesIn,
  sheetPoint,
  viewOn,
  zoomAbout,
} from "../src/atlas/sheet";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

// The data router hands each navigation's Request jsdom's AbortSignal, which Node's Request refuses: drop it here.
const NodeRequest = globalThis.Request;
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.Request = class extends NodeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init === undefined ? init : { ...init, signal: null });
    }
  } as typeof Request;
});
afterAll(() => {
  globalThis.Request = NodeRequest;
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("the vintage sheet's geometry", () => {
  it("puts a map pixel where the atlas drew it: 3 sheet px a map px, inside an 80 px frame", () => {
    expect(sheetPoint(0, 0)).toEqual([240, 240]);
    expect(sheetPoint(1122, 1402)).toEqual([3606, 4446]);
    expect([SHEET_W, SHEET_H]).toEqual([3846, 4896]);
  });

  it("fits the whole sheet, centres it, and never zooms past the closest view", () => {
    const k = fitZoom(800, 600);
    expect(k).toBeCloseTo(600 / SHEET_H);
    const v = clampView({ k: 0.01, tx: 999, ty: 999 }, 800, 600);
    expect(v.k).toBeCloseTo(k);
    expect(v.tx).toBeCloseTo((800 - SHEET_W * k) / 2);
    expect(v.ty).toBeCloseTo(0);
    expect(clampView({ k: 50, tx: 0, ty: 0 }, 800, 600).k).toBe(MAX_ZOOM);
  });

  it("keeps the point under the cursor in place when zooming", () => {
    const start = { k: 0.5, tx: -400, ty: -300 };
    const [cx, cy] = [300, 200];
    const before = [(cx - start.tx) / start.k, (cy - start.ty) / start.k];
    const v = zoomAbout(start, 1.6, cx, cy, 800, 600);
    expect((cx - v.tx) / v.k).toBeCloseTo(before[0]!);
    expect((cy - v.ty) / v.k).toBeCloseTo(before[1]!);
  });

  it("centres a place, and loads the full sheet only once the lighter copy would be enlarged", () => {
    const [px, py] = sheetPoint(754, 744);
    const v = viewOn(px, py, 0.75, 800, 600);
    expect(px * v.k + v.tx).toBeCloseTo(400);
    expect(py * v.k + v.ty).toBeCloseTo(300);
    expect(needsFullSheet(0.18, 1)).toBe(false);
    expect(needsFullSheet(0.18, 3)).toBe(true);
    expect(needsFullSheet(0.75, 1)).toBe(true);
  });
});

describe("the gazetteer", () => {
  it("names every marker and the regions the sheet letters, Dwarf Nation and Surfer Nation among them", () => {
    const ids = new Set(ATLAS_PLACES.map((p) => p.id));
    for (const m of STARTER_MARKERS) expect(ids.has(m.id), m.id).toBe(true);
    for (const n of ["Oko Desert", "Monk Nation", "Sonic Nation", "Dwarf Nation", "Surfer Nation"]) {
      expect(ATLAS_PLACES.find((p) => p.name === n)?.kind, n).toBe("Region");
    }
    expect(ATLAS_PLACES.map((p) => p.name)).toEqual([...ATLAS_PLACES.map((p) => p.name)].sort((a, b) => a.localeCompare(b)));
    expect(new Set(ATLAS_PLACES.map((p) => p.id)).size).toBe(ATLAS_PLACES.length);
  });

  it("lists the places a region holds, from the markers' own territories", () => {
    const dwarf = placesIn(placeById("dwarf-nation")!).map((p) => p.id);
    expect(dwarf).toEqual(expect.arrayContaining(["musa", "errongi"]));
    const surfer = placesIn(placeById("surfer-nation")!).map((p) => p.id);
    expect(surfer).toEqual(expect.arrayContaining(["marina"]));
    expect(placesIn(placeById("musa")!)).toEqual([]);
  });

  it("finds by name or kind, ignoring case, and only markers go to the 3D atlas", () => {
    expect(findPlaces("NATION").map((p) => p.name)).toEqual(
      expect.arrayContaining(["Dwarf Nation", "Monk Nation", "Sonic Nation", "Surfer Nation"]),
    );
    expect(findPlaces("criminal location").every((p) => p.kind === "Criminal location")).toBe(true);
    expect(findPlaces("")).toHaveLength(ATLAS_PLACES.length);
    expect(placeById("musa")?.in3d).toBe(true);
    expect(placeById("dwarf-nation")?.in3d).toBe(false);
  });
});

async function mount(path: string): Promise<ReturnType<typeof createMemoryRouter>> {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
  });
  // The pages load on demand: let the lazy route settle.
  for (let i = 0; i < 20 && document.querySelector(".bw-atlas") === null; i++) {
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
  return router;
}

describe("/atlas and /atlas/vintage", () => {
  it("redirects the old /map to /atlas", async () => {
    const router = await mount("/map");
    expect(router.state.location.pathname).toBe("/atlas");
  });

  it("frames the 3D atlas, with the switch showing it, and offers the vintage map where 3D can't run", async () => {
    await mount("/atlas#musa");
    const current = document.querySelector('.bw-atlas__view[aria-current="page"]');
    expect(current?.textContent).toBe("3D atlas");
    expect(document.querySelector(".bw-atlas__views a[href='/atlas/vintage']")?.textContent).toBe("Vintage map");
    expect(document.querySelectorAll("h1")).toHaveLength(1);
    const frame = document.querySelector<HTMLIFrameElement>("iframe.bw-atlas3d__frame");
    expect(frame?.getAttribute("src")).toBe("/living-atlas/app/#musa");
    expect(document.querySelector(".bw-atlas3d__note")).toBeNull();
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { atlas: "unsupported" }, origin: "https://elsewhere.example" }));
    });
    expect(document.querySelector(".bw-atlas3d__note")).toBeNull();
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { atlas: "unsupported" }, origin: window.location.origin }));
    });
    expect(document.querySelector(".bw-atlas3d__note a")?.getAttribute("href")).toBe("/atlas/vintage");
  });

  it("shows the vintage map alone, finds a place, and tells what the markers say of it", async () => {
    const router = await mount("/atlas/vintage");
    expect(document.querySelector('.bw-atlas__view[aria-current="page"]')?.textContent).toBe("Vintage map");
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector(".bw-vmap__layer img")?.getAttribute("src")).toBe("/living-atlas/vintage/map-1600.jpg");
    expect(document.querySelectorAll(".bw-vmap__place")).toHaveLength(ATLAS_PLACES.length);

    const find = document.querySelector<HTMLInputElement>(".bw-vmap__find")!;
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(find, "musa");
      find.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const hits = [...document.querySelectorAll(".bw-vmap__place")];
    expect(hits).toHaveLength(1);
    act(() => (hits[0] as HTMLButtonElement).click());

    const card = document.querySelector(".bw-vmap__card")!;
    expect(card.querySelector(".bw-vmap__name")?.textContent).toBe("Musa");
    expect(card.querySelector(".bw-vmap__desc")?.textContent).toBe("The Dwarf Nation's capital.");
    expect(card.querySelector(".bw-vmap__to3d")?.getAttribute("href")).toBe("/atlas#musa");
    expect(router.state.location.hash).toBe("#musa");
    expect(document.querySelector(".bw-vmap__ring")).not.toBeNull();
  });

  it("opens on a lettered region named in the address and lists the places in it", async () => {
    await mount("/atlas/vintage#dwarf-nation");
    const card = document.querySelector(".bw-vmap__card")!;
    expect(card.querySelector(".bw-vmap__name")?.textContent).toBe("Dwarf Nation");
    expect(card.querySelector(".bw-vmap__to3d")).toBeNull();
    const names = [...card.querySelectorAll(".bw-vmap__members button")].map((b) => b.textContent);
    expect(names).toEqual(expect.arrayContaining(["Musa", "Errongi"]));
  });
});
