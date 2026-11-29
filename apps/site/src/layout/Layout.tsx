import { Outlet, ScrollRestoration, useLocation } from "react-router-dom";
import { Nav } from "./Nav";
import { Footer } from "./Footer";
import { verticalFor } from "./siteLinks";
import { usePageViews } from "../useAnalytics";
import { RouteMeta } from "../seo/RouteMeta";

/**
 * Shared chrome. The fountain (/) is the way in: it fills the screen on its
 * own, with no bar or footer (its orbs are the navigation). Every interior
 * page gets the compact nav and the footer, and lends its vertical's colour
 * to the page (data-vertical, design/tokens.css).
 */
export function Layout() {
  usePageViews();
  const { pathname } = useLocation();
  if (pathname === "/") {
    return (
      <div className="eu-shell eu-shell--fountain">
        <a className="eu-skip" href="#fountain-orbs">
          Skip to the fountain's destinations
        </a>
        <main className="eu-main eu-main--fountain" id="main">
          <Outlet />
        </main>
        <RouteMeta />
        <ScrollRestoration />
      </div>
    );
  }
  return (
    <div className="eu-shell" data-vertical={verticalFor(pathname) ?? undefined}>
      <a className="eu-skip" href="#main">
        Skip to content
      </a>
      <Nav />
      <main className="eu-main" id="main">
        <Outlet />
      </main>
      <RouteMeta />
      <Footer />
      <ScrollRestoration />
    </div>
  );
}
