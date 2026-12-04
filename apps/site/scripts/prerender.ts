/**
 * Prerender the public pages into static HTML (run after the client and server
 * builds; see the site's "build" script).
 *
 *   dist/index.html            /            (the fountain, at rest)
 *   dist/<page>.html           /play, /cards, /manga, /shop, /blog, /map
 *   dist/blog/<slug>.html      every blog post
 *   dist/404.html              any other path, served with a 404 status
 *   dist/app-shell.html        the manga platform Worker's page for addresses with no file
 *   dist/sitemap.xml           every path above but the 404
 *
 * Files are named <page>.html, not <page>/index.html, so Workers static assets
 * (html_handling "auto-trailing-slash") serve /blog at /blog with no redirect,
 * the canonical form.
 *
 * Blog posts come from posts.ts, or, with the manga platform built in, from the
 * published rows of public.blog_posts, read once here (src/blog/blogBuild.ts).
 * If that read fails the build warns and carries on: /blog is written without
 * its entries and no post pages are, so nothing stale ships; the app reads the
 * posts in the browser.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "../dist");
const ssrEntry = path.resolve(here, "../dist-ssr/entry-server.js");

/** The blog's posts as the entry hands them over (opaque here); null when they couldn't be read. */
type BlogPosts = readonly unknown[] | null;

interface ServerEntry {
  render(path: string): Promise<{ html: string; modules: string[] }>;
  metaFor(path: string, posts: BlogPosts): unknown;
  publicPaths(posts: BlogPosts): string[];
  loadBlog(): Promise<{ posts: BlogPosts; problem: string | null }>;
  primeBlog(posts: BlogPosts): void;
  headHtml(meta: unknown): string;
  sitemapXml(paths: readonly string[]): string;
  redirectsFile(): string;
  NOT_FOUND_META: unknown;
}

const META_START = "<!--route-meta:start-->";
const META_END = "<!--route-meta:end-->";
const ROOT = '<div id="root"></div>';

function fileFor(route: string): string {
  if (route === "/") return path.join(dist, "index.html");
  return path.join(dist, ...route.slice(1).split("/")) + ".html";
}

/** Vite's build manifest: source module → its chunk and the chunks it imports. */
type Manifest = Record<string, { file: string; name?: string; imports?: string[]; isEntry?: boolean; isDynamicEntry?: boolean }>;

/** A page module's manifest key: its source path, or, when Vite merged it into
 *  a chunk it shares with something else (the map with its 3D flight mode),
 *  that chunk, which is named after the module. */
function manifestKey(manifest: Manifest, module: string): string {
  if (manifest[module] !== undefined) return module;
  const name = path.basename(module).replace(/\.[^.]+$/, "");
  const key = Object.keys(manifest).find((k) => manifest[k]?.isDynamicEntry === true && manifest[k]?.name === name);
  if (key === undefined) throw new Error(`${module} is not in the build manifest`);
  return key;
}

/**
 * <link rel="modulepreload"> for a page's own chunk and the shared chunks it
 * imports (not the entry, which index.html already loads), so the browser
 * fetches them alongside the entry instead of after it.
 */
function preloads(manifest: Manifest, modules: readonly string[]): string {
  const files = new Set<string>();
  const visit = (key: string): void => {
    const chunk = manifest[key];
    if (chunk === undefined || chunk.isEntry === true || files.has(chunk.file)) return;
    files.add(chunk.file);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  for (const m of modules) visit(manifestKey(manifest, m));
  return [...files].map((f) => `
    <link rel="modulepreload" crossorigin href="/${f}" />`).join("");
}

const HTML_TAG = '<html lang="en">';

/**
 * `route` is the path this file was rendered for ("*" for the 404, which fits
 * any path). With the manga platform, the Worker answers app-only paths
 * (/account, a chapter) with index.html; index.html's inline guard compares
 * the route with the address and hides a mismatched page until the app renders.
 */
function page(template: string, head: string, body: string, route: string): string {
  const start = template.indexOf(META_START);
  const end = template.indexOf(META_END);
  if (start < 0 || end < start) throw new Error("index.html is missing the route-meta markers");
  if (!template.includes(ROOT)) throw new Error(`index.html is missing ${ROOT}`);
  if (!template.includes(HTML_TAG)) throw new Error(`index.html is missing ${HTML_TAG}`);
  return (template.slice(0, start) + head + template.slice(end + META_END.length))
    .replace(HTML_TAG, `<html lang="en" data-route="${route}">`)
    .replace(ROOT, `<div id="root" data-prerendered>${body}</div>`);
}

/** index.html with its route-meta markers kept, a noindex default head between them, and an empty root. */
function appShell(template: string): string {
  const start = template.indexOf(META_START);
  const end = template.indexOf(META_END);
  if (start < 0 || end < start) throw new Error("index.html is missing the route-meta markers");
  if (!template.includes(ROOT)) throw new Error(`index.html is missing ${ROOT}`);
  if (!template.includes(HTML_TAG)) throw new Error(`index.html is missing ${HTML_TAG}`);
  const head = `${META_START}
    <title>Euphoria Universe</title>
    <meta name="robots" content="noindex" />
    ${META_END}`;
  return (template.slice(0, start) + head + template.slice(end + META_END.length)).replace(
    HTML_TAG,
    '<html lang="en" data-route="*">',
  );
}

async function main(): Promise<void> {
  const entry = (await import(pathToFileURL(ssrEntry).href)) as ServerEntry;
  const template = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  const manifestFile = path.join(dist, ".vite", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Manifest;

  const blog = await entry.loadBlog();
  if (blog.posts === null) {
    console.warn(
      `  warning: ${blog.problem ?? "the blog posts couldn't be read"}. /blog is prerendered without its entries ` +
        "and no post pages are written; the app loads them in the browser.",
    );
  }
  entry.primeBlog(blog.posts);
  const paths = entry.publicPaths(blog.posts);

  for (const route of paths) {
    const meta = entry.metaFor(route, blog.posts);
    if (meta === null) throw new Error(`${route}: no metadata in seo/meta.ts`);
    const { html: body, modules } = await entry.render(route);
    const html = page(template, entry.headHtml(meta) + preloads(manifest, modules), body, route);
    const file = fileFor(route);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    console.log(`  ${route.padEnd(36)} → ${path.relative(dist, file)} (${Math.round(html.length / 1024)} KB)`);
  }

  const missing = await entry.render("/this-page-does-not-exist");
  const notFound = page(template, entry.headHtml(entry.NOT_FOUND_META), missing.html, "*");
  fs.writeFileSync(path.join(dist, "404.html"), notFound);
  console.log(`  ${"(any other path)".padEnd(36)} → 404.html`);

  // The page the manga platform's Worker sends for an address with no file of its own: a post or chapter
  // published after this build, the reader, account and admin (apps/edge/src/pages.ts). It is the app with
  // nothing prerendered, so the app renders the page; the Worker replaces the route-meta block (the markers
  // stay for it) with that page's title and description. Never in the sitemap, and never indexed by itself.
  fs.writeFileSync(path.join(dist, "app-shell.html"), appShell(template));
  console.log(`  ${"(pages without a file)".padEnd(36)} → app-shell.html`);

  fs.writeFileSync(path.join(dist, "sitemap.xml"), entry.sitemapXml(paths));
  console.log(`  sitemap.xml: ${paths.length} URLs`);

  // Moved addresses (seo/redirects.ts), answered by the static host before any page: Cloudflare reads _redirects
  // from the assets' root and doesn't serve it.
  const redirects = entry.redirectsFile();
  fs.writeFileSync(path.join(dist, "_redirects"), redirects);
  console.log(`  _redirects: ${redirects.split("\n").filter(Boolean).length} moved addresses`);

  // The manifest was only for this step; it isn't part of the site.
  fs.rmSync(path.join(dist, ".vite"), { recursive: true, force: true });
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
