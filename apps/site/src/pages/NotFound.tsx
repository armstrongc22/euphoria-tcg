import { Link } from "react-router-dom";
import { usePageTitle } from "../usePageTitle";
import { VERTICALS } from "../layout/siteLinks";

/** Catch-all 404 page: say so plainly and offer the four ways back in. */
export function NotFound() {
  usePageTitle("Not Found");
  return (
    <div className="bw-notfound">
      <p className="bw-eyebrow">Lost in the dark</p>
      <h1 className="bw-display">This path leads nowhere.</h1>
      <p className="bw-lede">The page you were looking for doesn&apos;t exist, or not yet. The fountain is the way back.</p>
      <div className="bw-notfound__actions">
        <Link to="/" className="eu-btn">
          Return to the fountain
        </Link>
      </div>
      <ul className="bw-notfound__routes" aria-label="Or go to">
        {VERTICALS.map((v) => (
          <li key={v.key}>
            <Link to={v.to} className="bw-link">
              {v.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
