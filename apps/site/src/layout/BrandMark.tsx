import { Link } from "react-router-dom";

const BASE = import.meta.env.BASE_URL;

/**
 * The carved EUPHORIA title from the fountain, small: the same render (screened
 * onto the dark bar, so its black stone disappears), so every interior page
 * carries the mark the visitor met at the fountain. It leads back there.
 */
export function BrandMark({ className = "" }: { className?: string }) {
  return (
    <Link to="/" className={`bw-brand ${className}`.trim()} aria-label="EUPHORIA: return to the fountain">
      <img
        src={`${BASE}fountain/title/euphoria-glow-1200.jpg`}
        alt=""
        width={1200}
        height={320}
        decoding="async"
      />
    </Link>
  );
}
