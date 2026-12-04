import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ATLAS_PLACES,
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
  type AtlasPlace,
  type SheetView,
} from "./sheet";

const BASE = import.meta.env.BASE_URL;
const PREVIEW = `${BASE}living-atlas/vintage/map-1600.jpg`;
const FULL = `${BASE}living-atlas/vintage/map.jpg`;
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const KEY_STEPS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [80, 0],
  ArrowRight: [-80, 0],
  ArrowUp: [0, 80],
  ArrowDown: [0, -80],
};

/**
 * The vintage map (/atlas/vintage): the ancient-style sheet, dragged and zoomed like a chart on a table, with a
 * gazetteer that flies to a place and shows what the markers say of it. The lighter copy shows first; the full sheet
 * loads once a view would enlarge it. A place in the address (#musa) opens on that place.
 */
export function VintageMap() {
  const vp = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  const view = useRef<SheetView>({ k: 0.1, tx: 0, ty: 0 });
  const flight = useRef(0);
  const wantFull = useRef(false);
  const wholeSheet = useRef(true);
  const [full, setFull] = useState(false);
  const [fullReady, setFullReady] = useState(false);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<AtlasPlace | null>(null);
  const [ring, setRing] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const { hash } = useLocation();
  const navigate = useNavigate();

  const size = (): [number, number] => [Math.max(1, vp.current?.clientWidth ?? 1), Math.max(1, vp.current?.clientHeight ?? 1)];

  function apply(v: SheetView): void {
    const [w, h] = size();
    const c = clampView(v, w, h);
    view.current = c;
    if (layer.current) layer.current.style.transform = `translate(${c.tx}px, ${c.ty}px) scale(${c.k})`;
    const kFit = fitZoom(w, h);
    wholeSheet.current = c.k <= kFit * 1.01;
    if (zoomLabel.current) zoomLabel.current.textContent = wholeSheet.current ? "Whole sheet" : `${(c.k / kFit).toFixed(1)}×`;
    if (!wantFull.current && needsFullSheet(c.k, window.devicePixelRatio || 1)) {
      wantFull.current = true;
      setFull(true);
    }
  }
  function fit(): void {
    cancelAnimationFrame(flight.current);
    const [w, h] = size();
    apply({ k: fitZoom(w, h), tx: 0, ty: 0 });
  }
  function zoomAt(f: number, cx?: number, cy?: number): void {
    cancelAnimationFrame(flight.current);
    const [w, h] = size();
    apply(zoomAbout(view.current, f, cx ?? w / 2, cy ?? h / 2, w, h));
  }
  function flyTo(px: number, py: number, k: number): void {
    cancelAnimationFrame(flight.current);
    const [w, h] = size();
    const to = viewOn(px, py, k, w, h);
    const from = view.current;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still || typeof requestAnimationFrame !== "function") return apply(to);
    const t0 = performance.now();
    const step = (now: number): void => {
      const t = Math.min(1, (now - t0) / 650);
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      apply({ k: from.k * (to.k / from.k) ** e, tx: from.tx + (to.tx - from.tx) * e, ty: from.ty + (to.ty - from.ty) * e });
      if (t < 1) flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
  }
  function choose(p: AtlasPlace): void {
    setChosen(p);
    setRing((r) => r + 1);
    setListOpen(false);
    navigate({ hash: p.id }, { replace: true, preventScrollReset: true });
    const [x, y] = sheetPoint(p.x, p.y);
    flyTo(x, y, p.region ? 0.32 : 0.75);
  }

  // Fit the sheet before the first paint, then open on the place in the address, if any.
  useClientLayoutEffect(() => {
    fit();
    setReady(true);
    const p = placeById(decodeURIComponent(hash.slice(1)));
    if (p !== undefined) choose(p);
    return () => cancelAnimationFrame(flight.current);
    // Mount only: later address changes come from choose() itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dragging (one pointer), pinching (two), the wheel and resizing.
  useEffect(() => {
    const el = vp.current;
    if (el === null) return;
    const pts = new Map<number, [number, number]>();
    let pinch: { d: number; m: [number, number] } | null = null;
    const rel = (e: { clientX: number; clientY: number }): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const down = (e: PointerEvent): void => {
      if ((e.target as Element).closest("button, a, input")) return;
      el.setPointerCapture?.(e.pointerId);
      pts.set(e.pointerId, rel(e));
      el.classList.add("is-dragging");
      cancelAnimationFrame(flight.current);
    };
    const move = (e: PointerEvent): void => {
      const q = pts.get(e.pointerId);
      if (q === undefined) return;
      const p = rel(e);
      if (pts.size === 1) apply({ ...view.current, tx: view.current.tx + p[0] - q[0], ty: view.current.ty + p[1] - q[1] });
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()] as [[number, number], [number, number]];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (pinch !== null && pinch.d > 0) {
          const [w, h] = size();
          const moved = { ...view.current, tx: view.current.tx + m[0] - pinch.m[0], ty: view.current.ty + m[1] - pinch.m[1] };
          apply(zoomAbout(moved, d / pinch.d, m[0], m[1], w, h));
        }
        pinch = { d, m };
      }
    };
    const up = (e: PointerEvent): void => {
      pts.delete(e.pointerId);
      pinch = null;
      if (pts.size === 0) el.classList.remove("is-dragging");
    };
    const wheel = (e: WheelEvent): void => {
      e.preventDefault();
      const [x, y] = rel(e);
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0018)), x, y);
    };
    const dbl = (e: MouseEvent): void => {
      if ((e.target as Element).closest("button, a, input")) return;
      const [x, y] = rel(e);
      zoomAt(2, x, y);
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("dblclick", dbl);
    // A resize keeps the whole sheet in view if it was, and otherwise the view as it is.
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            const [w, h] = size();
            apply(wholeSheet.current ? { k: fitZoom(w, h), tx: 0, ty: 0 } : view.current);
          })
        : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("dblclick", dbl);
      ro?.disconnect();
    };
    // The handlers read refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onKey(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.target !== e.currentTarget) return;
    const step = KEY_STEPS[e.key];
    if (step !== undefined) apply({ ...view.current, tx: view.current.tx + step[0], ty: view.current.ty + step[1] });
    else if (e.key === "+" || e.key === "=") zoomAt(1.4);
    else if (e.key === "-") zoomAt(1 / 1.4);
    else if (e.key === "0") fit();
    else return;
    e.preventDefault();
  }

  const hits = findPlaces(query);
  const members = chosen !== null ? placesIn(chosen) : [];
  const ringAt = chosen !== null ? sheetPoint(chosen.x, chosen.y) : null;

  return (
    <div className="bw-vmap">
      <div
        className="bw-vmap__vp"
        ref={vp}
        tabIndex={0}
        onKeyDown={onKey}
        aria-label="The vintage map of Euphoria. Drag to move; use the plus, minus and arrow keys to zoom and move, and 0 to see the whole sheet."
      >
        <p className="bw-vmap__loading">Unrolling the map…</p>
        <div
          className="bw-vmap__layer"
          ref={layer}
          data-ready={ready ? "" : undefined}
          style={{ width: SHEET_W, height: SHEET_H }}
        >
          <img src={PREVIEW} alt="The vintage map of Euphoria: every city, territory and sunken ruin lettered in an aged hand" decoding="async" />
          {full && (
            <img
              className={fullReady ? "bw-vmap__full is-ready" : "bw-vmap__full"}
              src={FULL}
              alt=""
              decoding="async"
              onLoad={() => setFullReady(true)}
            />
          )}
          {ringAt !== null && <div key={ring} className="bw-vmap__ring" style={{ left: ringAt[0], top: ringAt[1] }} aria-hidden="true" />}
        </div>
        <div className="bw-vmap__ctl">
          <button type="button" onClick={() => zoomAt(1.6)} aria-label="Zoom in">
            +
          </button>
          <button type="button" onClick={() => zoomAt(1 / 1.6)} aria-label="Zoom out">
            −
          </button>
          <button type="button" onClick={fit} aria-label="Show the whole map">
            ⤢
          </button>
        </div>
        <button
          type="button"
          className="bw-vmap__places-btn"
          aria-expanded={listOpen}
          aria-controls="bw-vmap-gazetteer"
          onClick={() => setListOpen((o) => !o)}
        >
          Places
        </button>
        <span className="bw-vmap__zoom" ref={zoomLabel} aria-hidden="true">
          Whole sheet
        </span>
        {chosen !== null && (
          <section className="bw-vmap__card" aria-label={chosen.name} aria-live="polite">
            <button type="button" className="bw-vmap__close" onClick={() => setChosen(null)} aria-label="Close">
              ×
            </button>
            <p className="bw-vmap__kind">{[chosen.kind, chosen.territory].filter(Boolean).join(" · ")}</p>
            <h2 className="bw-vmap__name">{chosen.name}</h2>
            {chosen.description !== "" && <p className="bw-vmap__desc">{chosen.description}</p>}
            {members.length > 0 && (
              <p className="bw-vmap__members">
                <span>Places here</span>
                {members.map((m) => (
                  <button type="button" key={m.id} onClick={() => choose(m)}>
                    {m.name}
                  </button>
                ))}
              </p>
            )}
            {chosen.in3d && (
              <Link className="bw-vmap__to3d" to={{ pathname: "/atlas", hash: chosen.id }}>
                See it in 3D
              </Link>
            )}
          </section>
        )}
      </div>
      <aside className="bw-vmap__gaz" id="bw-vmap-gazetteer" data-open={listOpen ? "" : undefined} aria-label="Gazetteer">
        <div className="bw-vmap__gaz-head">
          <h2>Gazetteer</h2>
          <button type="button" className="bw-vmap__gaz-close" onClick={() => setListOpen(false)} aria-label="Close the gazetteer">
            ×
          </button>
        </div>
        <input
          className="bw-vmap__find"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hits[0] !== undefined) {
              e.preventDefault();
              choose(hits[0]);
            }
          }}
          placeholder="Find a place"
          aria-label="Find a place"
          autoComplete="off"
        />
        <ul className="bw-vmap__list">
          {hits.map((p) => (
            <li key={p.id}>
              <button type="button" className="bw-vmap__place" aria-current={chosen?.id === p.id ? "true" : undefined} onClick={() => choose(p)}>
                {p.name}
                <span>{p.kind}</span>
              </button>
            </li>
          ))}
          {hits.length === 0 && <li className="bw-vmap__none">No place by that name.</li>}
        </ul>
        <p className="bw-vmap__count">{ATLAS_PLACES.length} names on the sheet</p>
      </aside>
    </div>
  );
}
