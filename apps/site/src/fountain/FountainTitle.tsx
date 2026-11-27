import { useCallback, useState } from "react";
import {
  DEFAULT_TITLE,
  TITLE_RENDER,
  TITLE_SIZES,
  TITLE_STORAGE_KEY,
  TITLE_TEXT,
  TITLE_TREATMENTS,
  pickTitle,
  showTitlePicker,
  titleImage,
  type TitleKey,
} from "./titles";

const BASE = import.meta.env.BASE_URL;

interface TitleState {
  title: TitleKey;
  comparing: boolean;
}

function readTitleState(): TitleState {
  const dev = import.meta.env.DEV;
  if (typeof window === "undefined") return { title: DEFAULT_TITLE, comparing: dev };
  const search = window.location.search;
  const comparing = showTitlePicker(search, dev);
  let stored: string | null = null;
  if (comparing) {
    try {
      stored = window.localStorage.getItem(TITLE_STORAGE_KEY);
    } catch {
      // Storage blocked: the picker just starts on the default.
    }
  }
  return { title: pickTitle(search, stored), comparing };
}

/** The selected title treatment, and whether the comparison picker is shown. */
export function useTitleTreatment(): TitleState & { choose: (key: TitleKey) => void } {
  const [state, setState] = useState(readTitleState);
  const choose = useCallback((key: TitleKey) => {
    setState((s) => ({ ...s, title: key }));
    try {
      window.localStorage.setItem(TITLE_STORAGE_KEY, key);
    } catch {
      // Not remembered; the choice still applies.
    }
  }, []);
  return { ...state, choose };
}

/**
 * EUPHORIA, cut into the darkness above the fountain and glowing from within
 * (see titles.ts). The glow is the heading's image; the two rake layers over
 * it are the fountain's light drifting across the stone, faded in and out by
 * fountain-title.css. They load lazily and are dropped under reduced motion.
 */
export function FountainTitle({ treatment }: { treatment: TitleKey }) {
  const glow = titleImage(BASE, treatment, "glow", 1200);
  const glowFull = titleImage(BASE, treatment, "glow", 2400);
  return (
    <h1 className={`bwf-title bwf-title--${treatment}`}>
      <img
        className="bwf-title__glow"
        src={glow}
        srcSet={`${glow} 1200w, ${glowFull} 2400w`}
        sizes={TITLE_SIZES}
        width={TITLE_RENDER.width}
        height={TITLE_RENDER.height}
        alt={TITLE_TEXT}
        decoding="async"
      />
      {(["rake-l", "rake-r"] as const).map((layer) => (
        <img
          key={layer}
          className={`bwf-title__rake bwf-title__rake--${layer.slice(-1)}`}
          src={titleImage(BASE, treatment, layer, 1200)}
          width={TITLE_RENDER.width / 2}
          height={TITLE_RENDER.height / 2}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
        />
      ))}
    </h1>
  );
}

/** Comparison only: switch the title between the treatments. */
export function TitlePicker({
  value,
  onChange,
}: {
  value: TitleKey;
  onChange: (key: TitleKey) => void;
}) {
  return (
    <div className="bwf-typeset" role="group" aria-label="Title typeface (comparison)">
      <span className="bwf-typeset__label" aria-hidden="true">
        Title
      </span>
      {TITLE_TREATMENTS.map((t) => (
        <button
          key={t.key}
          type="button"
          className="bwf-typeset__option"
          aria-pressed={value === t.key}
          title={t.label}
          onClick={() => onChange(t.key)}
        >
          {t.short}
        </button>
      ))}
    </div>
  );
}
