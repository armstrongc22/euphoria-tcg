/**
 * The chrome's hooks for the manga platform (Phase 2). On the public site
 * (release/phase-1) this file is empty; here it is filled from the platform's
 * build flag, so the nav, menu and footer stay identical on both branches and a
 * build without VITE_MANGA_PLATFORM=1 is still exactly the public site.
 */
import { createElement, type ReactNode } from "react";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";
import { NavAccount, NavEditor } from "../platform/NavAccount";

export interface ChromeLink {
  readonly to: string;
  readonly label: string;
}

/** True when the manga platform (accounts, Premium, the reader) is built in. */
export const PLATFORM_ENABLED = MANGA_PLATFORM_ENABLED;

/** The account link (Sign in / Account), once auth is configured. */
export function AccountLink({ className }: { className?: string }): ReactNode {
  return PLATFORM_ENABLED ? createElement(NavAccount, { className: className ?? "" }) : null;
}

/**
 * "Editor" (the publishing dashboard), beside the account link for an admin
 * account; nothing for anyone else. `item` renders it as its own <li>.
 */
export function EditorLink({ className, item }: { className?: string; item?: boolean }): ReactNode {
  return PLATFORM_ENABLED ? createElement(NavEditor, { className: className ?? "", item: item === true }) : null;
}

/** Extra quiet destinations for the nav and menu. */
export const PLATFORM_MORE_LINKS: readonly ChromeLink[] = PLATFORM_ENABLED ? [{ to: "/premium", label: "Premium" }] : [];

/** Extra footer columns. */
export const PLATFORM_FOOTER_COLUMNS: ReadonlyArray<{ readonly head: string; readonly links: readonly ChromeLink[] }> =
  PLATFORM_ENABLED
    ? [
        {
          head: "Membership",
          links: [
            { to: "/premium", label: "Premium" },
            { to: "/roadmap", label: "Roadmap" },
            { to: "/account", label: "Account" },
          ],
        },
        {
          head: "Legal",
          links: [
            { to: "/terms", label: "Terms" },
            { to: "/privacy", label: "Privacy" },
            { to: "/subscription-terms", label: "Subscription terms" },
          ],
        },
      ]
    : [];
