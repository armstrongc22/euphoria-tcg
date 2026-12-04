import { Link } from "react-router-dom";
import { EXTERNAL_LINKS } from "../siteConfig";
import { PLATFORM_FOOTER_COLUMNS } from "./platform";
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
                <Link to="/atlas">World atlas</Link>
              </li>
            </ul>
          </div>
          <div className="bw-footer__col">
            <p className="bw-footer__head">Follow</p>
            <ul>
              <li>
                <Link to="/manga#kickstarter">Founder List</Link>
              </li>
              {EXTERNAL_LINKS.map((l) => (
                <li key={l.key}>
                  <a href={l.href} rel="noopener" target="_blank">
                    {l.label}
                    <span className="bw-sr"> (opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
          {PLATFORM_FOOTER_COLUMNS.map((col) => (
            <div className="bw-footer__col" key={col.head}>
              <p className="bw-footer__head">{col.head}</p>
              <ul>
                {col.links.map((l) => (
                  <li key={l.to}>
                    <Link to={l.to}>{l.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}
