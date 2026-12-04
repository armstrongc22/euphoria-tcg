/**
 * Build-time rendering of the public pages (scripts/prerender.ts). Each page's
 * HTML is rendered from the same routes the browser uses, so crawlers and
 * link previews get real content and links without running the app; in the
 * browser the app then renders over it (main.tsx). Nothing here runs in
 * production at request time: the output is plain static HTML.
 */
import { StrictMode } from "react";
import { prerender } from "react-dom/static";
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from "react-router-dom";
import { routes } from "./routes";

export { metaFor, publicPaths, NOT_FOUND_META, SITE_URL } from "./seo/meta";
export { headHtml } from "./seo/head";
export { sitemapXml } from "./seo/sitemap";
export { redirectsFile } from "./seo/redirects";
/** The blog posts to prerender (posts.ts, or the published rows read now), then handed to the pages. */
export { loadBlogForPrerender as loadBlog } from "./blog/blogBuild";
export { primeBlogForPrerender as primeBlog } from "./blog/blogData";

const handler = createStaticHandler(routes);

export interface Rendered {
  html: string;
  /** Source files of the on-demand pages this path uses (routes.tsx `handle.module`). */
  modules: string[];
}

export async function render(path: string): Promise<Rendered> {
  const context = await handler.query(new Request(`https://euphoriauniverse.com${path}`));
  if (context instanceof Response) throw new Error(`${path}: the router answered with a redirect`);
  const router = createStaticRouter(handler.dataRoutes, context);
  // prerender (not renderToString) waits for the manga platform's lazily
  // loaded pages, so they are written out in full rather than as a fallback.
  const { prelude } = await prerender(
    <StrictMode>
      <StaticRouterProvider router={router} context={context} hydrate={false} />
    </StrictMode>,
  );
  const html = await new Response(prelude).text();
  const modules = context.matches
    .map((m) => (m.route.handle as { module?: unknown } | undefined)?.module)
    .filter((m): m is string => typeof m === "string");
  return { html, modules };
}
