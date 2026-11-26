import { createBrowserRouter, type RouteObject } from "react-router-dom";
import { Layout } from "./layout/Layout";
import { Home } from "./pages/Home";
import { Play } from "./pages/Play";
import { Cards } from "./pages/Cards";
import { Manga } from "./pages/Manga";
import { Shop } from "./pages/Shop";
import { Blog } from "./pages/Blog";
import { BlogPost } from "./pages/BlogPost";
import { MapPage } from "./pages/MapPage";
import { NotFound } from "./pages/NotFound";
import { MANGA_PLATFORM_ENABLED } from "./platform/flags";
import { buildPlatformRoutes } from "./platform/routes";

/** Pages shared by both route trees (unchanged). */
const EXISTING: RouteObject[] = [
  { index: true, element: <Home /> },
  { path: "play", element: <Play /> },
  { path: "cards", element: <Cards /> },
  { path: "shop", element: <Shop /> },
  { path: "blog", element: <Blog /> },
  { path: "blog/:slug", element: <BlogPost /> },
  { path: "map", element: <MapPage /> },
];

/**
 * Single source of truth for the Euphoria Universe routes. The Layout renders
 * the shared nav/footer around an <Outlet/>; each route below is a placeholder
 * shell for now (the /play TCG board and the /map 3D scene come later).
 *
 * The manga subscription platform (accounts, reader, Premium, admin) is only
 * routed when VITE_MANGA_PLATFORM=1 at build time; otherwise this is exactly
 * the existing site, including the pre-launch /manga page.
 */
export const routes: RouteObject[] = MANGA_PLATFORM_ENABLED
  ? buildPlatformRoutes({ layout: <Layout />, existing: EXISTING, notFound: <NotFound /> })
  : [
      {
        element: <Layout />,
        children: [
          ...EXISTING,
          { path: "manga", element: <Manga /> },
          { path: "*", element: <NotFound /> },
        ],
      },
    ];

export const router = createBrowserRouter(routes);
