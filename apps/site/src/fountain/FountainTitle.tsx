import { useCallback, useState } from "react";
import {
  DEFAULT_TITLE,
  TITLE_STORAGE_KEY,
  TITLE_TEXT,
  TITLE_TREATMENTS,
  pickTitle,
  showTitlePicker,
  titleText,
  type TitleKey,
} from "./titles";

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
 * EUPHORIA, carved into the darkness above the fountain. Three stacked copies
 * of the word make the inscription: the lit lower lip of the cut (behind), the
 * carved floor with its shadowed upper wall and lit lower wall (the SVG filter
 * below), and a faint reflection that drifts across the edges now and then
 * (in front). Assistive technology reads the plain word once.
 */
export function FountainTitle({ treatment }: { treatment: TitleKey }) {
  const text = titleText(treatment);
  return (
    <h1 className={`bwf-title bwf-title--${treatment}`}>
      <span className="bwf-title__name">{TITLE_TEXT}</span>
      <span className="bwf-title__lip" aria-hidden="true">
        {text}
      </span>
      <span className="bwf-title__face" aria-hidden="true">
        {text}
      </span>
      <span className="bwf-title__glint" aria-hidden="true">
        {text}
      </span>
      <svg className="bwf-title__defs" width="0" height="0" aria-hidden="true" focusable="false">
        <filter
          id="bwf-carve"
          x="-5%"
          y="-25%"
          width="110%"
          height="150%"
          colorInterpolationFilters="sRGB"
        >
          {/* The stone around the letters (the glyphs' inverse). */}
          <feComponentTransfer in="SourceAlpha" result="stone">
            <feFuncA type="table" tableValues="1 0" />
          </feComponentTransfer>
          {/* The upper wall of the cut, in shadow. */}
          <feOffset in="stone" dy="2" result="stoneDown" />
          <feGaussianBlur in="stoneDown" stdDeviation="0.9" result="stoneDownSoft" />
          <feComposite in="stoneDownSoft" in2="SourceAlpha" operator="in" result="upperWall" />
          <feFlood floodColor="#04050a" floodOpacity="0.82" />
          <feComposite in2="upperWall" operator="in" result="shade" />
          {/* The lower wall, catching the fountain's light: a fine pearl edge. */}
          <feOffset in="stone" dy="-1" result="stoneUp" />
          <feComposite in="stoneUp" in2="SourceAlpha" operator="in" result="lowerWall" />
          <feFlood floodColor="#efe8da" floodOpacity="0.5" />
          <feComposite in2="lowerWall" operator="in" result="light" />
          <feMerge>
            <feMergeNode in="SourceGraphic" />
            <feMergeNode in="shade" />
            <feMergeNode in="light" />
          </feMerge>
        </filter>
      </svg>
    </h1>
  );
}

/** Comparison only: switch the title between the four treatments. */
export function TitlePicker({
  value,
  onChange,
}: {
  value: TitleKey;
  onChange: (key: TitleKey) => void;
}) {
  return (
    <div className="bwf-typeset" role="group" aria-label="Title typography (comparison)">
      <span className="bwf-typeset__label" aria-hidden="true">
        Title
      </span>
      {TITLE_TREATMENTS.map((t) => (
        <button
          key={t.key}
          type="button"
          className={`bwf-typeset__option bwf-typeset__option--${t.key}`}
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
