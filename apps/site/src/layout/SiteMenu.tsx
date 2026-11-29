import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useLocation } from "react-router-dom";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { NavAccount } from "../platform/NavAccount";
import { BrandMark } from "./BrandMark";
import { MORE_LINKS, VERTICALS } from "./siteLinks";

/**
 * The menu: open/closed state that closes itself on navigation and on Escape,
 * and hands focus back to the button that opened it.
 */
export function useSiteMenu() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const buttonRef = useRef<HTMLButtonElement>(null);

  // location.key changes on every navigation, hash-only ones included.
  useEffect(() => setOpen(false), [location.key]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return {
    open,
    buttonRef,
    toggle: () => setOpen((o) => !o),
    close: () => {
      setOpen(false);
      buttonRef.current?.focus();
    },
  };
}

/**
 * The full site navigation in one sheet: the four verticals (the fountain's
 * orbs, in their order and colours), then the quieter destinations, the
 * account, and the way back to the fountain. Portaled to <body>, so no
 * ancestor's backdrop-filter or transform can clip a fixed-position sheet.
 */
export function SiteSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const sheetRef = useRef<HTMLElement>(null);

  // Focus moves into the sheet when it opens.
  useEffect(() => {
    sheetRef.current?.querySelector<HTMLElement>("a, button")?.focus();
  }, []);

  return createPortal(
    <div className="bw-sheet-backdrop" onClick={onClose}>
      <nav id={id} ref={sheetRef} className="bw-sheet" aria-label="Menu" onClick={(e) => e.stopPropagation()}>
        <div className="bw-sheet__head">
          <BrandMark />
          <button type="button" className="bw-sheet__close" onClick={onClose}>
            Close
          </button>
        </div>
        <ul className="bw-sheet__verticals">
          {VERTICALS.map((v) => (
            <li key={v.key}>
              <NavLink to={v.to} className="bw-sheet__vertical" style={{ "--orb": v.color } as CSSProperties}>
                <span className="bw-orb-dot" aria-hidden="true" />
                <span className="bw-sheet__label">{v.label}</span>
                <span className="bw-sheet__blurb">{v.blurb}</span>
              </NavLink>
            </li>
          ))}
        </ul>
        <ul className="bw-sheet__more">
          {MORE_LINKS.filter((l) => !l.platform || MANGA_PLATFORM_ENABLED).map((l) => (
            <li key={l.to}>
              <NavLink to={l.to} className="bw-sheet__minor">
                {l.label}
              </NavLink>
            </li>
          ))}
          <li>
            <Link to="/manga#kickstarter" className="bw-sheet__minor">
              Founder List
            </Link>
          </li>
          {MANGA_PLATFORM_ENABLED ? (
            <li>
              <NavAccount className="bw-sheet__minor" />
            </li>
          ) : null}
        </ul>
        <Link to="/" className="bw-sheet__home">
          Return to the fountain
        </Link>
      </nav>
    </div>,
    document.body,
  );
}
