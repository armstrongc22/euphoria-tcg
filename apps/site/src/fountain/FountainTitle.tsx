import type { CSSProperties } from "react";
import { FOUNTAIN_ORBS, type OrbKey } from "./fountain";
import { TITLE_RENDER, TITLE_SIZES, TITLE_TEXT, titleImage, type TitleWord } from "./titles";

const BASE = import.meta.env.BASE_URL;

function glowImage(word: TitleWord, alt: string, lazy: boolean) {
  const glow = titleImage(BASE, word, "glow", 1200);
  const glowFull = titleImage(BASE, word, "glow", 2400);
  return (
    <img
      className="bwf-title__glow"
      src={glow}
      srcSet={`${glow} 1200w, ${glowFull} 2400w`}
      sizes={TITLE_SIZES}
      width={TITLE_RENDER.width}
      height={TITLE_RENDER.height}
      alt={alt}
      decoding="async"
      {...(lazy ? { loading: "lazy" as const, fetchPriority: "low" as const } : {})}
    />
  );
}

/**
 * The carved header (see titles.ts). EUPHORIA by default; while an orb is
 * active, that orb's destination, revealed in its place, the orb's colour
 * catching the walls of the cut. The words crossfade (fountain-title.css).
 *
 * The heading's accessible name stays "Euphoria": the destination words are
 * decoration, and each orb link already names where it goes.
 *
 * `decor` false leaves out the hover words and the raking light (their
 * wrappers stay, so nothing moves): the stage turns it on once the page has
 * loaded. A word that is asked for sooner is fetched at once.
 */
export function FountainTitle({ active, decor = true }: { active: OrbKey | null; decor?: boolean }) {
  return (
    <h1 className="bwf-title" data-word={active ?? "euphoria"}>
      <span className="bwf-title__word bwf-title__word--euphoria" data-shown={active === null}>
        {glowImage("euphoria", TITLE_TEXT, false)}
        {(decor ? (["rake-l", "rake-r"] as const) : []).map((layer) => (
          <img
            key={layer}
            className={`bwf-title__rake bwf-title__rake--${layer.slice(-1)}`}
            src={titleImage(BASE, "euphoria", layer, 1200)}
            width={TITLE_RENDER.width / 2}
            height={TITLE_RENDER.height / 2}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
          />
        ))}
      </span>
      {FOUNTAIN_ORBS.map((orb) => {
        const edge = `url("${titleImage(BASE, orb.key, "edge", 1200)}")`;
        return (
          <span
            key={orb.key}
            className={`bwf-title__word bwf-title__word--${orb.key}`}
            data-shown={active === orb.key}
            aria-hidden="true"
            style={{ "--orb": orb.color } as CSSProperties}
          >
            {decor || active === orb.key ? (
              <>
                {glowImage(orb.key, "", true)}
                <span className="bwf-title__edge" style={{ WebkitMaskImage: edge, maskImage: edge }} />
              </>
            ) : null}
          </span>
        );
      })}
    </h1>
  );
}
