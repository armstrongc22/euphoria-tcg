import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  ARRIVAL_SECONDS,
  FOUNTAIN_ORBS,
  INTRO_TIMEOUT_MS,
  SESSION_KEY,
  chooseOpening,
  clipMime,
  clipUrl,
  pickFormat,
  pickSize,
  posterUrl,
  type Opening,
  type VideoFormat,
  type VideoSize,
} from "./fountain";
import { FountainTitle, TitlePicker, useTitleTreatment } from "./FountainTitle";

const BASE = import.meta.env.BASE_URL;

/** waiting: the awakening is downloading (the stage is dark); intro: it is
 *  playing; rest: the ambient loop (or its still) with the orb links live. */
type Phase = "waiting" | "intro" | "rest";

interface Setup {
  opening: Opening;
  format: VideoFormat | null;
  size: VideoSize;
}

/** The frame's CSS width under fountain.css: contained in the stage on
 *  landscape screens, 150% of the viewport (side darkness cropped) on
 *  portrait ones. */
function estimateFrameWidth(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w <= h) return w * 1.5;
  return Math.min(w, (h - 68) * (16 / 9));
}

/**
 * Read once, on the first client render: the opening has to be known before
 * the first paint, or a first-time visitor would see the rest-state still
 * flash before the awakening's darkness. Without a window (server rendering,
 * tests) the stage renders its rest state as a still.
 */
function readSetup(): Setup {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { opening: "still", format: null, size: "1080" };
  }
  const probe = document.createElement("video");
  const format =
    typeof probe.canPlayType === "function" ? pickFormat((t) => probe.canPlayType(t)) : null;
  const size = pickSize(estimateFrameWidth(), window.devicePixelRatio);
  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  let seen = false;
  try {
    seen = window.sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    // Storage blocked: treat as a first visit.
  }
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return {
    opening: chooseOpening({
      format,
      reducedMotion,
      saveData: conn?.saveData === true,
      effectiveType: conn?.effectiveType,
      seen,
    }),
    format,
    size,
  };
}

/**
 * Download a clip whole and hand back a blob: URL. The static host answers
 * Range requests with the full file (200), and Safari will not play — nor
 * Chrome reliably loop — a plain URL served that way; a blob: URL is local
 * and fully seekable in every browser.
 */
async function loadClip(url: string, mime: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const blob = new Blob([await res.arrayBuffer()], { type: mime });
  return URL.createObjectURL(blob);
}

/**
 * The Black Water Fountain: the homepage's cinematic stage. First visit in a
 * session: darkness, then the 36 s awakening, which ends on the first frame of
 * the seamless ambient loop and hands over to it without a cut. Later visits
 * open on the loop. Reduced motion / Save-Data open on the still. The EUPHORIA
 * title is carved into the frame's branding space and the four orbs become links once
 * the camera has settled on them.
 */
export function FountainStage() {
  const [setup] = useState(readSetup);
  const awakening = setup.opening === "awakening";
  const [phase, setPhase] = useState<Phase>(awakening ? "waiting" : "rest");
  const [arrived, setArrived] = useState(!awakening);
  const [introSrc, setIntroSrc] = useState<string | null>(null);
  const [loopSrc, setLoopSrc] = useState<string | null>(null);
  const [wantLoop, setWantLoop] = useState(setup.opening !== "still");
  const [ambient, setAmbient] = useState<"playing" | "paused">(
    setup.opening === "still" ? "paused" : "playing",
  );
  const titles = useTitleTreatment();
  const introRef = useRef<HTMLVideoElement>(null);
  const loopRef = useRef<HTMLVideoElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const toRest = useCallback(() => {
    introRef.current?.pause();
    setPhase("rest");
    setArrived(true);
  }, []);

  // The awakening: download (time-limited), then play.
  useEffect(() => {
    if (!awakening || setup.format === null) return;
    const ac = new AbortController();
    let timedOut = false;
    let url: string | null = null;
    const timer = window.setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, INTRO_TIMEOUT_MS);
    loadClip(clipUrl(BASE, "awakening", setup.format, setup.size), clipMime(setup.format), ac.signal)
      .then((u) => {
        url = u;
        setIntroSrc(u);
      })
      .catch(() => {
        if (ac.signal.aborted && !timedOut) return; // unmounted
        if (phaseRef.current === "waiting") toRest();
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      ac.abort();
      window.clearTimeout(timer);
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [awakening, setup, toRest]);

  useEffect(() => {
    const v = introRef.current;
    if (introSrc === null || v === null || phaseRef.current !== "waiting") return;
    let cancelled = false;
    v.play()
      .then(() => {
        if (cancelled || phaseRef.current !== "waiting") return;
        setPhase("intro");
        try {
          window.sessionStorage.setItem(SESSION_KEY, "1");
        } catch {
          // Storage blocked: the awakening simply plays again next time.
        }
      })
      .catch(() => {
        // Autoplay refused (e.g. iOS Low Power Mode): open on the rest state.
        if (!cancelled && phaseRef.current === "waiting") toRest();
      });
    return () => {
      cancelled = true;
    };
  }, [introSrc, toRest]);

  // The ambient loop. During an awakening it waits until the awakening has
  // started, so the two downloads don't compete for the opening seconds.
  const loopGate = !(awakening && phase === "waiting");
  useEffect(() => {
    if (!wantLoop || !loopGate || setup.format === null) return;
    const ac = new AbortController();
    let url: string | null = null;
    loadClip(clipUrl(BASE, "loop", setup.format, setup.size), clipMime(setup.format), ac.signal)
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
  }, [wantLoop, loopGate, setup]);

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

  const toggleAmbient = (): void => {
    if (ambient === "paused") {
      setWantLoop(true);
      setAmbient("playing");
    } else {
      setAmbient("paused");
    }
  };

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
          fetchPriority={awakening ? "low" : "high"}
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
        {awakening ? (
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
            onEnded={toRest}
          />
        ) : null}

        <FountainTitle treatment={titles.title} />

        <nav className="bwf-orbs" aria-label="Fountain">
          {FOUNTAIN_ORBS.map((orb) => (
            <Link
              key={orb.key}
              to={orb.to}
              className={`bwf-orb bwf-orb--${orb.key}`}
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

      <div className="bwf-controls">
        {!resting ? (
          <button type="button" className="bwf-control" onClick={toRest}>
            Skip intro
          </button>
        ) : setup.format !== null ? (
          <button
            type="button"
            className="bwf-control"
            onClick={toggleAmbient}
            aria-label={ambient === "playing" ? "Pause the fountain animation" : "Play the fountain animation"}
          >
            {ambient === "playing" ? "Pause" : "Play"}
          </button>
        ) : null}
      </div>

      {titles.comparing ? <TitlePicker value={titles.title} onChange={titles.choose} /> : null}
    </div>
  );
}
