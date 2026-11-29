import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import {
  ARRIVAL_SECONDS,
  FOUNTAIN_ORBS,
  NO_SELECTION,
  ORB_POOL_Y,
  SESSION_KEY,
  activeOrb,
  chooseOpening,
  clipBytes,
  downloadTooSlow,
  isTapPointer,
  smallerAwakening,
  openingReason,
  selectOrb,
  tapAction,
  clipMime,
  clipUrl,
  pickFormat,
  pickSize,
  posterUrl,
  type Opening,
  type OrbKey,
  type VideoFormat,
  type VideoSize,
} from "./fountain";
import { FountainTitle } from "./FountainTitle";
import { track } from "../analytics";

const BASE = import.meta.env.BASE_URL;

/** waiting: the awakening is downloading (the stage is dark); intro: it is
 *  playing; rest: the ambient loop (or its still) with the orb links live. */
type Phase = "waiting" | "intro" | "rest";

interface Setup {
  opening: Opening;
  /** Why it opened that way: an OpeningReason, or "replay" (asked for from the menu). */
  reason: string;
  format: VideoFormat | null;
  size: VideoSize;
  /** Offer "Play the awakening" at rest (a connection too slow to wait for it). */
  offer: boolean;
}

/** The frame's CSS width under fountain.css: contained in the full-screen
 *  stage on landscape screens, 150% of the viewport (side darkness cropped)
 *  on portrait ones. */
function estimateFrameWidth(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w <= h) return w * 1.5;
  return Math.min(w, h * (16 / 9));
}

/** Has this browser seen the awakening? This session, or an earlier visit:
 *  returning visitors open on the living fountain, not the whole cinematic. */
function awakeningSeen(): boolean {
  for (const store of ["sessionStorage", "localStorage"] as const) {
    try {
      if (window[store].getItem(SESSION_KEY) === "1") return true;
    } catch {
      // Storage blocked: try the next, else treat as a first visit.
    }
  }
  return false;
}

function rememberAwakening(): void {
  for (const store of ["sessionStorage", "localStorage"] as const) {
    try {
      window[store].setItem(SESSION_KEY, "1");
    } catch {
      // Storage blocked: the awakening simply plays again next time.
    }
  }
}

/**
 * Read once, on the first client render: the opening has to be known before
 * the first paint, or a first-time visitor would see the rest-state still
 * flash before the awakening's darkness. Without a window (server rendering,
 * tests) the stage renders its rest state as a still.
 */
function readSetup(replay: boolean): Setup {
  if (typeof window === "undefined" || typeof document === "undefined") {
    // The prerendered page: the small still (phones keep it, so nothing is
    // fetched twice; large screens swap in the full one once the app starts).
    return { opening: "still", reason: "no_video", format: null, size: "540", offer: false };
  }
  const probe = document.createElement("video");
  const format =
    typeof probe.canPlayType === "function" ? pickFormat((t) => probe.canPlayType(t)) : null;
  const size = pickSize(estimateFrameWidth(), window.devicePixelRatio);
  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  const seen = awakeningSeen();
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const input = { format, reducedMotion, saveData: conn?.saveData === true, effectiveType: conn?.effectiveType, seen };
  // A replay is asked for by name, so it plays even where the visit would
  // otherwise open on the still (reduced motion, Save-Data), if video can play.
  if (replay && format !== null) return { opening: "awakening", reason: "replay", format, size, offer: false };
  // The browser's bandwidth estimate (navigator.connection.downlink) is not
  // used: at the start of a session it can report ~1.5 Mbps on a fast line.
  // Whether the awakening can arrive in time is judged from its download.
  const opening = chooseOpening(input);
  const reason = openingReason(input);
  return { opening, reason, format, size, offer: reason === "slow_network" && format !== null };
}

/**
 * True once the page has loaded and the browser is idle: the header's hover
 * words and raking light are fetched then, so they never compete with the app
 * or the cinematic for a slow connection. False in the prerendered HTML.
 */
function useAfterLoad(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let idle = 0;
    const go = (): void => {
      if (cancelled) return;
      const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
      if (typeof w.requestIdleCallback === "function") idle = w.requestIdleCallback(() => !cancelled && setReady(true), { timeout: 2000 });
      else idle = window.setTimeout(() => !cancelled && setReady(true), 300);
    };
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", go);
      const w = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, []);
  return ready;
}

/** Keyboard focus (not the focus a mouse click or tap leaves behind). */
function hasVisibleFocus(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true; // No :focus-visible support: treat any focus as the keyboard's.
  }
}

/**
 * Download a clip whole and hand back a blob: URL. The static host answers
 * Range requests with the full file (200), and Safari will not play — nor
 * Chrome reliably loop — a plain URL served that way; a blob: URL is local
 * and fully seekable in every browser.
 */
async function loadClip(
  url: string,
  mime: string,
  signal: AbortSignal,
  onProgress?: (receivedBytes: number) => void,
): Promise<string> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  if (onProgress === undefined || res.body === null) {
    return URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: mime }));
  }
  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress(received);
  }
  return URL.createObjectURL(new Blob(chunks, { type: mime }));
}

/**
 * The Black Water Fountain: the homepage's cinematic stage. First visit in a
 * session: darkness, then the 36 s awakening, which ends on the first frame of
 * the seamless ambient loop and hands over to it without a cut. Later visits
 * open on the loop. Reduced motion / Save-Data open on the still. If the
 * awakening's download shows it can't arrive within a few seconds, the visit
 * falls back to the still, with "Play the awakening" offered. The EUPHORIA
 * title is carved into the frame's branding space and the four orbs become links once
 * the camera has settled on them.
 *
 * The orbs are the navigation, and one of them at a time can be active (see
 * selectOrb in fountain.ts). The active orb's destination is revealed in the
 * carved header, its light falls on the water and mist, and its ring shows.
 * Mouse: hover reveals, click goes. Touch and pen: a first tap reveals, a
 * second tap on the same orb goes, a tap elsewhere clears. Keyboard: focus
 * reveals, Enter or Space goes.
 */
export function FountainStage({ children, replay = false }: { children?: ReactNode; replay?: boolean } = {}) {
  const [setup] = useState(() => readSetup(replay));
  const awakening = setup.opening === "awakening";
  const replaying = setup.reason === "replay";
  const openedAt = useRef(0);
  const [phase, setPhase] = useState<Phase>(awakening ? "waiting" : "rest");
  // The awakening is wanted (downloading or downloaded): from the start on a
  // first visit, or once asked for with "Play the awakening".
  const [introWanted, setIntroWanted] = useState(awakening);
  const [offer, setOffer] = useState(setup.offer);
  // Both clips' size: the 1080p awakening switches to 540p if it is too slow
  // to arrive in time, and the loop follows it so the hand-over stays seamless.
  const [clipSize, setClipSize] = useState<VideoSize>(setup.size);
  // "Play the awakening" was pressed before it had downloaded: the picture
  // stays up, with the download's progress, until it can play.
  const [requested, setRequested] = useState(false);
  const [progress, setProgress] = useState(0);
  // Asked for by name (the menu's replay, or "Play the awakening"): it is
  // waited for however long it takes, with Skip always there.
  const explicitRef = useRef(replaying);
  const [arrived, setArrived] = useState(!awakening);
  const [introSrc, setIntroSrc] = useState<string | null>(null);
  const [loopSrc, setLoopSrc] = useState<string | null>(null);
  const [wantLoop, setWantLoop] = useState(setup.opening !== "still");
  const [ambient, setAmbient] = useState<"playing" | "paused">(
    setup.opening === "still" ? "paused" : "playing",
  );
  const [selection, dispatchOrb] = useReducer(selectOrb, NO_SELECTION);
  const active = activeOrb(selection);
  // The pointer type of the press that will produce the next click (a click
  // from Enter or a script has none).
  const pressRef = useRef<string | null>(null);
  const introRef = useRef<HTMLVideoElement>(null);
  const loopRef = useRef<HTMLVideoElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  // The header's hover words and raking light: after the page has loaded and,
  // on a first visit, once the awakening has downloaded (it is what the
  // visitor is waiting for; the orbs arrive only at its end).
  const loaded = useAfterLoad();
  const decor = loaded && (!awakening || introSrc !== null || phase === "rest");

  const toRest = useCallback(() => {
    introRef.current?.pause();
    setPhase("rest");
    setArrived(true);
  }, []);

  // Too slow to wait for in darkness: the still with the orbs now, and the
  // awakening offered (its download carries on, so it may be ready by then).
  const toSlowRest = useCallback(
    (reason: string) => {
      track("awakening_fallback", { reason });
      setOffer(true);
      setWantLoop(false);
      setAmbient("paused");
      toRest();
    },
    [toRest],
  );

  // How this visit opened, once.
  useEffect(() => {
    openedAt.current = performance.now();
    track("fountain_open", { opening: setup.opening, reason: setup.reason });
  }, [setup]);

  // Which orb lit up, and how (mouse, touch, keyboard). Only a change of orb
  // is an event, so the effect depends on the active orb alone.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  useEffect(() => {
    if (active === null) return;
    const sel = selectionRef.current;
    const input = sel.hover === active ? "mouse" : sel.tap === active ? "touch" : "keyboard";
    track("orb_highlight", { orb: active, input });
  }, [active]);

  // The awakening: download, then play. A first visit isn't kept in darkness:
  // the download's pace is judged as it runs, and if it can't arrive within
  // the budget the visit goes to rest (the download carries on in the
  // background, for "Play the awakening"). An asked-for awakening waits.
  useEffect(() => {
    if (!introWanted || setup.format === null) return;
    const format = setup.format;
    const ac = new AbortController();
    let url: string | null = null;
    let received = 0;
    const startedAt = performance.now();
    const total = clipBytes("awakening", format, clipSize);
    const watch = window.setInterval(() => {
      setProgress(Math.min(99, Math.floor((received / total) * 100)));
      if (explicitRef.current || phaseRef.current !== "waiting") return;
      const elapsed = performance.now() - startedAt;
      // A stalled download is caught too: its projected finish only grows.
      if (downloadTooSlow(elapsed, received, total)) {
        const smaller = smallerAwakening(format, clipSize, elapsed, received);
        if (smaller !== null) {
          // Stop this download now; the 540p one starts when this effect runs again.
          window.clearInterval(watch);
          ac.abort();
          setClipSize(smaller);
        } else {
          // At rest from here; the interval keeps reporting progress until the download ends.
          toSlowRest("slow_download");
        }
      }
    }, 250);
    loadClip(clipUrl(BASE, "awakening", format, clipSize), clipMime(format), ac.signal, (n) => {
      received = n;
    })
      .then((u) => {
        if (ac.signal.aborted) {
          URL.revokeObjectURL(u); // replaced by the 540p download, or unmounted
          return;
        }
        url = u;
        setIntroSrc(u);
      })
      .catch(() => {
        if (ac.signal.aborted) return; // replaced or unmounted
        setOffer(false);
        setRequested(false);
        if (phaseRef.current === "waiting") {
          track("awakening_fallback", { reason: "download_failed" });
          toRest();
        }
      })
      .finally(() => window.clearInterval(watch));
    return () => {
      ac.abort();
      window.clearInterval(watch);
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [introWanted, setup, clipSize, toRest, toSlowRest]);

  useEffect(() => {
    const v = introRef.current;
    if (introSrc === null || v === null || phase !== "waiting") return;
    let cancelled = false;
    v.play()
      .then(() => {
        if (cancelled || phaseRef.current !== "waiting") return;
        setPhase("intro");
        rememberAwakening();
        track("awakening_start", { replay: replaying, size: clipSize });
      })
      .catch(() => {
        // Autoplay refused (e.g. iOS Low Power Mode): open on the rest state.
        if (!cancelled && phaseRef.current === "waiting") {
          track("awakening_fallback", { reason: "autoplay_blocked" });
          toRest();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [introSrc, phase, toRest, replaying, clipSize]);

  // The ambient loop. During an awakening it waits until the awakening has
  // started, so the two downloads don't compete for the opening seconds.
  const loopGate = !(introWanted && phase === "waiting");
  useEffect(() => {
    if (!wantLoop || !loopGate || setup.format === null) return;
    const ac = new AbortController();
    let url: string | null = null;
    loadClip(clipUrl(BASE, "loop", setup.format, clipSize), clipMime(setup.format), ac.signal)
      .then((u) => {
        url = u;
        setLoopSrc(u);
      })
      .catch(() => {
        // The still stays up.
      });
    return () => {
      ac.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [wantLoop, loopGate, setup, clipSize]);

  // At rest the loop plays from its first frame: the awakening's last frame
  // is the frame just before it, so the hand-over is seamless.
  useEffect(() => {
    const v = loopRef.current;
    if (phase !== "rest" || loopSrc === null || v === null) return;
    if (ambient === "playing") {
      v.play().catch(() => setAmbient("paused"));
    } else {
      v.pause();
    }
  }, [phase, loopSrc, ambient]);

  // A tap anywhere but an orb clears a tapped selection.
  useEffect(() => {
    if (selection.tap === null) return;
    const onDown = (e: globalThis.PointerEvent): void => {
      if (e.pointerType === "mouse") return;
      if (e.target instanceof Element && e.target.closest(".bwf-orb")) return;
      dispatchOrb({ type: "clear" });
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [selection.tap]);

  const orbHandlers = (key: OrbKey) => ({
    onPointerEnter: (e: PointerEvent<HTMLAnchorElement>) => {
      if (e.pointerType === "mouse") dispatchOrb({ type: "hover", key });
    },
    onPointerLeave: (e: PointerEvent<HTMLAnchorElement>) => {
      if (e.pointerType === "mouse") dispatchOrb({ type: "unhover", key });
    },
    onPointerDown: (e: PointerEvent<HTMLAnchorElement>) => {
      pressRef.current = e.pointerType;
    },
    onPointerCancel: () => {
      pressRef.current = null;
    },
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      const press = pressRef.current;
      pressRef.current = null;
      // The first tap only reveals. (Link skips navigation when the click's
      // default is prevented.)
      if (isTapPointer(press) && tapAction(selection, key) === "reveal") {
        e.preventDefault();
        dispatchOrb({ type: "tap", key });
        return;
      }
      track("orb_select", {
        orb: key,
        input: press === null ? "keyboard" : isTapPointer(press) ? "touch" : "mouse",
        seconds_on_page: Math.round((performance.now() - openedAt.current) / 1000),
      });
    },
    onFocus: (e: FocusEvent<HTMLAnchorElement>) => {
      if (hasVisibleFocus(e.currentTarget)) dispatchOrb({ type: "focus", key });
    },
    onBlur: () => dispatchOrb({ type: "blur", key }),
    onKeyDown: (e: KeyboardEvent<HTMLAnchorElement>) => {
      pressRef.current = null;
      if (e.key === " ") e.preventDefault(); // not a page scroll
    },
    onKeyUp: (e: KeyboardEvent<HTMLAnchorElement>) => {
      // Space activates the orb, as it would a button.
      if (e.key === " ") {
        e.preventDefault();
        e.currentTarget.click();
      }
    },
  });

  const toggleAmbient = (): void => {
    if (ambient === "paused") {
      setWantLoop(true);
      setAmbient("playing");
    } else {
      setAmbient("paused");
    }
  };

  // Into the awakening, once it has downloaded: it opens on darkness and
  // hands over to the loop at its end, as on a first visit.
  const startAwakening = useCallback(() => {
    setOffer(false);
    setRequested(false);
    dispatchOrb({ type: "clear" });
    setArrived(false);
    setWantLoop(true);
    setAmbient("playing");
    setPhase("waiting");
  }, []);

  const playAwakening = (): void => {
    track("awakening_request", { ready: introSrc !== null });
    explicitRef.current = true;
    setIntroWanted(true);
    if (introSrc !== null) startAwakening();
    else setRequested(true);
  };

  useEffect(() => {
    if (requested && introSrc !== null) startAwakening();
  }, [requested, introSrc, startAwakening]);

  const poster = posterUrl(BASE, setup.size);
  const resting = phase === "rest";

  return (
    <div
      className="bwf-stage"
      data-phase={phase}
      data-arrived={arrived ? "true" : "false"}
      data-ambient={ambient}
    >
      <div className="bwf-frame">
        <img
          className={"bwf-layer bwf-layer--still" + (resting ? "" : " bwf-layer--hidden")}
          src={poster}
          alt=""
          width={1920}
          height={1080}
          decoding="async"
          // Not in the prerendered HTML: it is the same for first visits, whose
          // awakening starts from darkness and shouldn't wait behind the still.
          fetchPriority={typeof window === "undefined" ? undefined : awakening ? "low" : "high"}
        />
        {loopSrc !== null ? (
          <video
            ref={loopRef}
            className={"bwf-layer bwf-layer--loop" + (resting ? "" : " bwf-layer--hidden")}
            src={loopSrc}
            poster={poster}
            muted
            loop
            playsInline
            preload="auto"
            aria-hidden="true"
            tabIndex={-1}
          />
        ) : null}
        {introWanted ? (
          <video
            ref={introRef}
            className={"bwf-layer bwf-layer--intro" + (resting ? " bwf-layer--hidden" : "")}
            src={introSrc ?? undefined}
            muted
            playsInline
            preload="auto"
            aria-hidden="true"
            tabIndex={-1}
            onTimeUpdate={(e) => {
              if (e.currentTarget.currentTime >= ARRIVAL_SECONDS) setArrived(true);
            }}
            onEnded={() => {
              track("awakening_complete", { replay: replaying });
              toRest();
            }}
          />
        ) : null}

        {/* The active orb's light on the scene: a halo round the orb, a soft
            tint on the mist and water it overlooks, and a trace on its own
            reflection. Blended into the footage (fountain.css). */}
        <div className="bwf-light" aria-hidden="true">
          {FOUNTAIN_ORBS.map((orb) => {
            const style = {
              "--x": orb.x,
              "--y": orb.y,
              "--r": orb.r,
              "--pool-y": ORB_POOL_Y,
              "--orb": orb.color,
            } as CSSProperties;
            const shown = active === orb.key;
            return ["halo", "spill", "pool"].map((part) => (
              <span
                key={`${orb.key}-${part}`}
                className={`bwf-light__${part}`}
                data-shown={shown}
                style={style}
              />
            ));
          })}
        </div>

        <FountainTitle active={active} decor={decor} />

        <nav className="bwf-orbs" id="fountain-orbs" tabIndex={-1} aria-label="The fountain's destinations">
          {FOUNTAIN_ORBS.map((orb) => (
            <Link
              key={orb.key}
              to={orb.to}
              className={`bwf-orb bwf-orb--${orb.key}`}
              data-active={active === orb.key}
              {...orbHandlers(orb.key)}
              style={
                {
                  "--x": orb.x,
                  "--y": orb.y,
                  "--r": orb.r,
                  "--orb": orb.color,
                } as CSSProperties
              }
            >
              <span className="bwf-orb__ring" aria-hidden="true" />
              <span className="bwf-orb__label">{orb.label}</span>
            </Link>
          ))}
        </nav>
      </div>

      {/* Touch: say what the first tap did, and what the second will do. */}
      <p className="bwf-announce" aria-live="polite">
        {selection.tap !== null && active === selection.tap
          ? `${FOUNTAIN_ORBS.find((o) => o.key === selection.tap)?.label}. Tap again to open.`
          : ""}
      </p>

      <p className="bw-sr">
        EUPHORIA, a dark-fantasy universe. Four lights over the Black Water Fountain lead into it: the manga, the
        shop, the blog and lore, and the free trading card game.
      </p>

      {children !== undefined ? <div className="bwf-chrome-slot">{children}</div> : null}

      <div className="bwf-controls">
        {!resting ? (
          <button
            type="button"
            className="bwf-control"
            onClick={() => {
              track("awakening_skip", {
                at_seconds: Math.round(introRef.current?.currentTime ?? 0),
                started: phaseRef.current === "intro",
                replay: replaying,
              });
              rememberAwakening();
              // Skipped while it was still downloading: it can still be played later.
              if (phaseRef.current === "waiting") setOffer(true);
              toRest();
            }}
            aria-label="Skip the awakening"
          >
            Skip
          </button>
        ) : setup.format !== null ? (
          <>
            {offer || requested ? (
              <button
                type="button"
                className="bwf-control"
                onClick={playAwakening}
                disabled={requested}
                aria-busy={requested}
              >
                {requested ? (
                  <>
                    Preparing the awakening <span aria-hidden="true">· {progress}%</span>
                  </>
                ) : (
                  "Play the awakening"
                )}
              </button>
            ) : null}
            <button
              type="button"
              className="bwf-control"
              onClick={toggleAmbient}
              aria-label={ambient === "playing" ? "Pause the fountain animation" : "Play the fountain animation"}
            >
              {ambient === "playing" ? "Pause" : "Play"}
            </button>
          </>
        ) : null}
      </div>

    </div>
  );
}
