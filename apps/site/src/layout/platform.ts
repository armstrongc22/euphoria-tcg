/**
 * The chrome's hooks for the manga platform (Phase 2). The public site (Phase 1)
 * ships without the platform, so these are empty here: no account link, no
 * membership or legal columns. The platform branch fills this one file, which
 * keeps the nav, menu and footer identical on both branches.
 */
import type { ReactNode } from "react";

export interface ChromeLink {
  readonly to: string;
  readonly label: string;
}

/** True when the manga platform (accounts, Premium, the reader) is built in. */
export const PLATFORM_ENABLED = false;

/** The account link (Sign in / Account). None without the platform. */
export function AccountLink(_props: { className?: string }): ReactNode {
  return null;
}

/** Extra quiet destinations for the nav and menu (e.g. Premium). */
export const PLATFORM_MORE_LINKS: readonly ChromeLink[] = [];

/** Extra footer columns (e.g. Membership, Legal). */
export const PLATFORM_FOOTER_COLUMNS: ReadonlyArray<{ readonly head: string; readonly links: readonly ChromeLink[] }> = [];
