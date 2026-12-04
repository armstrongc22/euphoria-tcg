import type { ComponentType } from "react";
import { Navigate, type RouteObject } from "react-router-dom";
import { Layout } from "./layout/Layout";
import { Home } from "./pages/Home";
import { NotFound } from "./pages/NotFound";
import { RouteError } from "./pages/RouteError";
import { MANGA_PLATFORM_ENABLED } from "./platform/flags";
import { buildPlatformRoutes } from "./platform/routes";
import { REDIRECTS } from "./seo/redirects";

/**
 * A page loaded on demand, in its own chunk, so the fountain (and every other
 * page) doesn't download the card archive, the blog or the map. `module` names
 * the page's source file: the prerender uses it to preload the page's chunk
 * in that page's HTML (scripts/prerender.ts), so nothing waits on it.
 */
function page(module: string, load: () => Promise<ComponentType>): Pick<RouteObject, "lazy" | "handle"> {
  return { lazy: async () => ({ Component: await load() }), handle: { module } };
}

/**
 * With the manga platform built in, the blog reads its published posts from
 * the database before the page renders (src/blog/blogLoaders.ts); without it
 * the blog has no loader and renders posts.ts, exactly as before.
 */
const BLOG_INDEX_LOADER: Pick<RouteObject, "loader"> = MANGA_PLATFORM_ENABLED
  ? { loader: (args) => import("./blog/blogLoaders").then((m) => m.blogIndexLoader(args)) }
  : {};
const BLOG_POST_LOADER: Pick<RouteObject, "loader"> = MANGA_PLATFORM_ENABLED
  ? { loader: (args) => import("./blog/blogLoaders").then((m) => m.blogPostLoader(args)) }
  : {};

/** The public pages, the same in both route trees. */
const EXISTING: RouteObject[] = [
  { index: true, element: <Home /> },
  { path: "play", ...page("src/pages/Play.tsx", () => import("./pages/Play").then((m) => m.Play)) },
  { path: "cards", ...page("src/pages/Cards.tsx", () => import("./pages/Cards").then((m) => m.Cards)) },
  { path: "shop", ...page("src/pages/Shop.tsx", () => import("./pages/Shop").then((m) => m.Shop)) },
  { path: "blog", ...BLOG_INDEX_LOADER, ...page("src/pages/Blog.tsx", () => import("./pages/Blog").then((m) => m.Blog)) },
  {
    path: "blog/:slug",
    ...BLOG_POST_LOADER,
    ...page("src/pages/BlogPost.tsx", () => import("./pages/BlogPost").then((m) => m.BlogPost)),
  },
  { path: "atlas", ...page("src/pages/Atlas.tsx", () => import("./pages/Atlas").then((m) => m.Atlas3DPage)) },
  { path: "atlas/vintage", ...page("src/pages/Atlas.tsx", () => import("./pages/Atlas").then((m) => m.VintageMapPage)) },
  ...REDIRECTS.map(([from, to]) => ({ path: from.slice(1), element: <Navigate to={to} replace /> })),
];

/**
 * Every route of the Euphoria Universe site. The Layout renders the shared
 * chrome around an <Outlet/>. Shared by the browser router (router.tsx) and the
 * build-time prerender (entry-server.tsx), so both always know the same pages.
 * The page stylesheets stay in the main bundle (pageStyles.ts) so the cascade
 * is the same whichever page loads first.
 *
 * The manga platform (accounts, the reader, Premium, admin) is routed only when
 * the build sets VITE_MANGA_PLATFORM=1; otherwise this is exactly the public
 * site on master, with the coming-soon /manga page.
 */
export const routes: RouteObject[] = MANGA_PLATFORM_ENABLED
  ? buildPlatformRoutes({ layout: <Layout />, existing: EXISTING, notFound: <NotFound /> }).map((r) => ({
      ...r,
      errorElement: <RouteError />,
    }))
  : [
      {
        element: <Layout />,
        errorElement: <RouteError />,
        children: [
          ...EXISTING,
          { path: "manga", ...page("src/pages/Manga.tsx", () => import("./pages/Manga").then((m) => m.Manga)) },
          { path: "*", element: <NotFound /> },
        ],
      },
    ];
