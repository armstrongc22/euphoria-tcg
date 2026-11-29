import { Link } from "react-router-dom";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { BrandMark } from "./BrandMark";
import { VERTICALS } from "./siteLinks";

/** Site footer: the mark, the destinations in three short columns, and a beta note. */
export function Footer() {
  return (
    <footer className="bw-footer">
      <div className="bw-footer__inner">
        <div className="bw-footer__brand">
          <BrandMark />
          <p className="bw-footer__line">A dark-fantasy universe in manga, cards and lore. Beta: worlds in progress.</p>
        </div>
        <nav className="bw-footer__links" aria-label="Footer">
          <div className="bw-footer__col">
            <p className="bw-footer__head">Explore</p>
            <ul>
              {VERTICALS.map((v) => (
                <li key={v.key}>
                  <Link to={v.to}>{v.label}</Link>
                </li>
              ))}
              <li>
                <Link to="/cards">Cards</Link>
              </li>
              <li>
                <Link to="/map">World map</Link>
              </li>
            </ul>
          </div>
          {MANGA_PLATFORM_ENABLED ? (
            <>
              <div className="bw-footer__col">
                <p className="bw-footer__head">Membership</p>
                <ul>
                  <li>
                    <Link to="/premium">Premium</Link>
                  </li>
                  <li>
                    <Link to="/roadmap">Roadmap</Link>
                  </li>
                  <li>
                    <Link to="/account">Account</Link>
                  </li>
                </ul>
              </div>
              <div className="bw-footer__col">
                <p className="bw-footer__head">Legal</p>
                <ul>
                  <li>
                    <Link to="/terms">Terms</Link>
                  </li>
                  <li>
                    <Link to="/privacy">Privacy</Link>
                  </li>
                  <li>
                    <Link to="/subscription-terms">Subscription terms</Link>
                  </li>
                </ul>
              </div>
            </>
          ) : null}
        </nav>
      </div>
    </footer>
  );
}
