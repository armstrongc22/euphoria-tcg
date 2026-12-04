/**
 * Route tree used ONLY when the manga platform flag is on (see flags.ts).
 *
 * Every platform page is lazy-loaded, so readers of existing pages download
 * nothing extra. This module imports no CSS and creates no page component
 * until buildPlatformRoutes() runs: with the flag off, the bundler drops it all.
 *
 * The reader lives outside <Layout/> (its own full-screen chrome); everything
 * else keeps the site's nav and footer.
 */
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { Outlet, type RouteObject } from "react-router-dom";
import { AuthProvider } from "./auth";
import { captureAttribution } from "./track";

function page<K extends string, P extends object>(
  load: () => Promise<Record<K, ComponentType<P>>>,
  name: K,
) {
  return lazy(async () => ({ default: (await load())[name] }));
}

/**
 * Lazy page components, created ONLY when the flag-on route tree is built.
 * Declared at module level they would be kept by the bundler (lazy() is not
 * provably pure) and emitted as unused chunks in flag-off builds.
 */
function platformPages() {
  return {
    Reader: page(() => import("./reader/Reader"), "Reader"),
    ChapterList: page(() => import("./catalogue/ChapterList"), "ChapterList"),
    ChapterDetail: page(() => import("./catalogue/ChapterDetail"), "ChapterDetail"),
    MangaHub: page(() => import("./pages/MangaHub"), "MangaHub"),
    Premium: page(() => import("./pages/Premium"), "Premium"),
    Roadmap: page(() => import("./pages/Roadmap"), "Roadmap"),
    Legal: page(() => import("./pages/Legal"), "Legal"),
    AccountLogin: page(() => import("./account/Login"), "AccountLogin"),
    AccountSignup: page(() => import("./account/Signup"), "AccountSignup"),
    AccountVerify: page(() => import("./account/Verify"), "AccountVerify"),
    AccountReset: page(() => import("./account/Reset"), "AccountReset"),
    AccountUpdatePassword: page(() => import("./account/UpdatePassword"), "AccountUpdatePassword"),
    AccountHome: page(() => import("./account/Account"), "AccountHome"),
    AdminLayout: page(() => import("./admin/AdminLayout"), "AdminLayout"),
    AdminOverview: page(() => import("./admin/Overview"), "AdminOverview"),
    AdminChapters: page(() => import("./admin/Chapters"), "AdminChapters"),
    AdminChapterEditor: page(() => import("./admin/ChapterEditor"), "AdminChapterEditor"),
    AdminStructure: page(() => import("./admin/Structure"), "AdminStructure"),
    AdminSettings: page(() => import("./admin/Settings"), "AdminSettings"),
    AdminSubscribers: page(() => import("./admin/Subscribers"), "AdminSubscribers"),
    AdminRoadmap: page(() => import("./admin/RoadmapAdmin"), "AdminRoadmap"),
    AdminBlog: page(() => import("./admin/BlogAdmin"), "AdminBlog"),
    AdminBlogEditor: page(() => import("./admin/BlogEditor"), "AdminBlogEditor"),
  };
}

/** Minimal inline fallback (no CSS dependency, so nothing loads when the flag is off). */
function Lazy({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div role="status" style={{ padding: "2rem 0", opacity: 0.7 }}>Loading…</div>}>
      {children}
    </Suspense>
  );
}

/** Session state for every platform page + first-touch attribution capture. */
function PlatformRoot() {
  useEffect(() => captureAttribution(), []);
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

/**
 * Builds the flag-on route tree around the existing pages. `shared` carries the
 * site's existing <Layout/> and page elements so they stay identical.
 */
export function buildPlatformRoutes(shared: {
  layout: ReactNode;
  existing: RouteObject[];
  notFound: ReactNode;
}): RouteObject[] {
  const {
    Reader,
    ChapterList,
    ChapterDetail,
    MangaHub,
    Premium,
    Roadmap,
    Legal,
    AccountLogin,
    AccountSignup,
    AccountVerify,
    AccountReset,
    AccountUpdatePassword,
    AccountHome,
    AdminLayout,
    AdminOverview,
    AdminChapters,
    AdminChapterEditor,
    AdminStructure,
    AdminSettings,
    AdminSubscribers,
    AdminRoadmap,
    AdminBlog,
    AdminBlogEditor,
  } = platformPages();
  const l = (node: ReactNode) => <Lazy>{node}</Lazy>;
  return [
    {
      element: <PlatformRoot />,
      children: [
        {
          element: shared.layout,
          children: [
            ...shared.existing,
            { path: "manga", element: l(<MangaHub />) },
            { path: "manga/chapters", element: l(<ChapterList />) },
            { path: "manga/chapter/:slug", element: l(<ChapterDetail />) },
            { path: "premium", element: l(<Premium />) },
            { path: "roadmap", element: l(<Roadmap />) },
            { path: "terms", element: l(<Legal doc="terms" />) },
            { path: "privacy", element: l(<Legal doc="privacy" />) },
            { path: "subscription-terms", element: l(<Legal doc="subscription" />) },
            { path: "account", element: l(<AccountHome />) },
            { path: "account/login", element: l(<AccountLogin />) },
            { path: "account/signup", element: l(<AccountSignup />) },
            { path: "account/verify", element: l(<AccountVerify />) },
            { path: "account/reset", element: l(<AccountReset />) },
            { path: "account/update-password", element: l(<AccountUpdatePassword />) },
            {
              path: "admin",
              element: l(<AdminLayout />),
              children: [
                { index: true, element: l(<AdminOverview />) },
                { path: "chapters", element: l(<AdminChapters />) },
                { path: "chapters/new", element: l(<AdminChapterEditor />) },
                { path: "chapters/:id", element: l(<AdminChapterEditor />) },
                { path: "blog", element: l(<AdminBlog />) },
                { path: "blog/new", element: l(<AdminBlogEditor />) },
                { path: "blog/:id", element: l(<AdminBlogEditor />) },
                { path: "structure", element: l(<AdminStructure />) },
                { path: "settings", element: l(<AdminSettings />) },
                { path: "subscribers", element: l(<AdminSubscribers />) },
                { path: "roadmap", element: l(<AdminRoadmap />) },
              ],
            },
            { path: "*", element: shared.notFound },
          ],
        },
        // Full-screen reader: outside the site chrome.
        { path: "manga/read/:slug", element: l(<Reader />) },
      ],
    },
  ];
}
