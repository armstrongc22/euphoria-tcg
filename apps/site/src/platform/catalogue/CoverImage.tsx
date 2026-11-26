import { useState } from "react";
import { publicMediaUrl } from "../api";

/** Public cover art with a typographic fallback when there is none (or it fails). */
export function CoverImage({
  assetId,
  label,
  className,
  eager = false,
}: {
  assetId: string | null;
  /** Shown on the fallback tile (e.g. "Chapter 3"). */
  label: string;
  className: string;
  eager?: boolean;
}) {
  const src = publicMediaUrl(assetId);
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className={`${className} cat-cover--fallback`} aria-hidden="true">
        <span>{label}</span>
      </div>
    );
  }
  return (
    <img
      className={className}
      src={src}
      alt=""
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
