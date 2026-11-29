import { useEffect, useState, type CSSProperties } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { NavAccount } from "../platform/NavAccount";
import { BrandMark } from "./BrandMark";
import { SiteSheet, useSiteMenu } from "./SiteMenu";
import { MORE_LINKS, VERTICALS, verticalFor } from "./siteLinks";

/**
 * The interior pages' navigation: a compact dark band. The carved mark leads
 * back to the fountain; the four verticals follow the orbs' order, each with
 * its orb's light, which brightens on the page you are in. The quieter links
 * and the account sit to the right. Narrow screens fold everything into the
 * menu sheet. The fountain itself has no bar (see FountainChrome).
 */
export function Nav() {
  const [condensed, setCondensed] = useState(false);
  const menu = useSiteMenu();
  const { pathname } = useLocation();
  const current = verticalFor(pathname);

  useEffect(() => {
    const onScroll = (): void => setCondensed(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header className="bw-nav" data-condensed={condensed}>
      <div className="bw-nav__inner">
        <BrandMark />
        <nav className="bw-nav__links" aria-label="Primary">
          <ul className="bw-nav__verticals">
            {VERTICALS.map((v) => (
              <li key={v.key}>
                <NavLink
                  to={v.to}
                  className="bw-nav__link bw-nav__link--vertical"
                  data-current={current === v.key}
                  style={{ "--orb": v.color } as CSSProperties}
                >
                  <span className="bw-orb-dot" aria-hidden="true" />
                  {v.label}
                </NavLink>
              </li>
            ))}
          </ul>
          <ul className="bw-nav__more">
            {MORE_LINKS.filter((l) => !l.platform || MANGA_PLATFORM_ENABLED).map((l) => (
              <li key={l.to}>
                <NavLink to={l.to} className="bw-nav__link bw-nav__link--minor">
                  {l.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="bw-nav__end">
          {MANGA_PLATFORM_ENABLED ? <NavAccount className="bw-nav__account" /> : null}
          <button
            ref={menu.buttonRef}
            type="button"
            className="bw-nav__menu"
            aria-expanded={menu.open}
            aria-controls="bw-sheet"
            onClick={menu.toggle}
          >
            <span className="bw-nav__menu-icon" aria-hidden="true" />
            Menu
          </button>
        </div>
      </div>
      {menu.open ? <SiteSheet id="bw-sheet" onClose={menu.close} /> : null}
    </header>
  );
}

/**
 * The fountain's own chrome: no bar, only the account and the menu in the
 * top corner, appearing with the orbs once the camera has settled (the stage
 * hides it until then). The orbs stay the primary navigation.
 */
export function FountainChrome() {
  const menu = useSiteMenu();
  return (
    <div className="bwf-chrome">
      {MANGA_PLATFORM_ENABLED ? <NavAccount className="bwf-chrome__link" /> : null}
      <button
        ref={menu.buttonRef}
        type="button"
        className="bwf-chrome__link bwf-chrome__menu"
        aria-expanded={menu.open}
        aria-controls="bw-sheet"
        onClick={menu.toggle}
      >
        <span className="bw-nav__menu-icon" aria-hidden="true" />
        Menu
      </button>
      {menu.open ? <SiteSheet id="bw-sheet" onClose={menu.close} /> : null}
    </div>
  );
}
