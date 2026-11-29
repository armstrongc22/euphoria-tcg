import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { applyMeta } from "./head";
import { metaFor } from "./meta";

/**
 * Keeps <head> (title, description, canonical, Open Graph, structured data) in
 * step with the route as the app navigates. Layout renders it after the
 * <Outlet/>, so its effect runs after the page's own and the table in
 * seo/meta.ts has the last word. Paths the table hands back to their page
 * (metaFor → null) keep whatever that page sets.
 */
export function RouteMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const meta = metaFor(pathname);
    if (meta !== null) applyMeta(document, meta);
  }, [pathname]);
  return null;
}
