import { TITLE_RENDER, TITLE_SIZES, TITLE_TEXT, titleImage } from "./titles";

const BASE = import.meta.env.BASE_URL;

/**
 * EUPHORIA, cut into the darkness above the fountain and glowing from within
 * (see titles.ts). The glow is the heading's image; the two rake layers over
 * it are the fountain's light drifting across the stone, faded in and out by
 * fountain-title.css. They load lazily and are dropped under reduced motion.
 */
export function FountainTitle() {
  const glow = titleImage(BASE, "glow", 1200);
  const glowFull = titleImage(BASE, "glow", 2400);
  return (
    <h1 className="bwf-title">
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
          src={titleImage(BASE, layer, 1200)}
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
