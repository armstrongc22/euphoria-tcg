import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";

const BASE = import.meta.env.BASE_URL;
const APP = `${BASE}living-atlas/app/`;

/**
 * The 3D atlas (/atlas): the Living Atlas's own browser app (public/living-atlas/app, copied in by the atlas repo's
 * web_03_site_bundle.py), framed on the page. It keeps its own panels and controls. The frame is made in the browser
 * only, so the prerendered page never starts a second copy; leaving the page removes it, which frees its graphics
 * memory. A place in the address (#port-troy) opens the atlas there. The app posts {atlas: "ready" | "unsupported"}
 * (same origin); without WebGL 2 the page offers the vintage map instead.
 */
export function Atlas3D() {
  const { hash } = useLocation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unsupported">("loading");

  useEffect(() => {
    setSrc(APP + hash);
    const onMessage = (e: MessageEvent): void => {
      if (e.origin !== window.location.origin) return;
      const msg = (e.data as { atlas?: unknown } | null)?.atlas;
      if (msg === "ready" || msg === "unsupported") setState(msg);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // The first address only; later places go to the running atlas (below) rather than reloading it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const win = frame.current?.contentWindow;
    if (state !== "ready" || hash === "" || win === null || win === undefined) return;
    try {
      if (win.location.hash !== hash) win.location.hash = hash;
    } catch {
      /* not the atlas's page (it failed to load): leave it */
    }
  }, [hash, state]);

  return (
    <div className="bw-atlas3d" data-state={state}>
      <p className="bw-atlas3d__loading">Loading the atlas…</p>
      {src !== null && (
        <iframe
          ref={frame}
          className="bw-atlas3d__frame"
          src={src}
          title="The 3D atlas of Euphoria: fly over its cities, territories and drowned ruins"
          allow="fullscreen"
        />
      )}
      {state === "unsupported" && (
        <div className="bw-atlas3d__note" role="status">
          <p className="bw-atlas3d__note-head">This device can't draw the 3D atlas.</p>
          <p>The vintage map shows the same world, every place lettered.</p>
          <Link className="bw-btn bw-btn--primary" to="/atlas/vintage">
            Open the vintage map
          </Link>
        </div>
      )}
    </div>
  );
}
