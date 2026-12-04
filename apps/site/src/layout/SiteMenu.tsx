import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { AccountLink, EditorLink, PLATFORM_ENABLED } from "./platform";
import { track } from "../analytics";
import { requestReplay } from "../fountain/replay";
import { EXTERNAL_LINKS } from "../siteConfig";
import { InterestForm } from "../signup/InterestForm";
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
 * account and any configured outside links (Substack, WEBTOON), the Dispatch
 * signup, the way back to the fountain and a discreet replay of the awakening. Portaled to <body>, so no
 * ancestor's backdrop-filter or transform can clip a fixed-position sheet.
 */
export function SiteSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  // Back to the fountain, which plays the awakening again from the dark.
  const replay = (): void => {
    track("awakening_replay", { from_path: pathname });
    navigate("/", { state: requestReplay() });
  };

  // Focus moves into the sheet when it opens.
  useEffect(() => {
    sheetRef.current?.querySelector<HTMLElement>("a, button")?.focus();
  }, []);

  return createPortal(
    <div className="bw-sheet-backdrop" onClick={onClose}>
      <div
        id={id}
        ref={sheetRef}
        className="bw-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bw-sheet__head">
          <BrandMark />
          <button type="button" className="bw-sheet__close" onClick={onClose}>
            Close
          </button>
        </div>
        <nav aria-label="Site">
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
            {MORE_LINKS.map((l) => (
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
            {PLATFORM_ENABLED ? (
              <li>
                <AccountLink className="bw-sheet__minor" />
              </li>
            ) : null}
            <EditorLink className="bw-sheet__minor" item />
          </ul>
          {EXTERNAL_LINKS.length > 0 ? (
            <ul className="bw-sheet__elsewhere" aria-label="Elsewhere">
              {EXTERNAL_LINKS.map((l) => (
                <li key={l.key}>
                  <a href={l.href} className="bw-sheet__minor" rel="noopener" target="_blank">
                    {l.label}
                    <span className="bw-sr"> (opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </nav>
        <section className="bw-sheet__dispatch" aria-labelledby={`${id}-dispatch`}>
          <h2 id={`${id}-dispatch`} className="bw-sheet__dispatch-title">
            The Dispatch
          </h2>
          <p className="bw-sheet__dispatch-line">News from the manga, the game and the world, a few times a month.</p>
          <InterestForm source="home" submitLabel="Join" />
        </section>
        <div className="bw-sheet__foot">
          <Link to="/" className="bw-sheet__home">
            Return to the fountain
          </Link>
          <button type="button" className="bw-sheet__replay" onClick={replay}>
            Replay the awakening
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
