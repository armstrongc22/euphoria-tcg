/**
 * Pages that have no prerendered file.
 *
 * The site is prerendered at build time, so a blog post or chapter published
 * after the last deploy has no file of its own, and neither do the reader, the
 * account screens or the admin. The static assets still answer first. A blog
 * post's file is served only while the post is still published (one taken down
 * after the build answers 404 at once, not at the next deploy). When the assets
 * have nothing (404), this decides what to send:
 *
 *  - an app-only screen (/account…, /admin…, /manga/read/…): the app shell,
 *    200, never indexed;
 *  - /blog/<slug> or /manga/chapter/<slug>: the shell carrying that page's
 *    title and description when the post or chapter is published (an anonymous
 *    read, so row-level security decides), otherwise the 404 page;
 *  - anything else: the 404 page, exactly as the assets returned it.
 *
 * The shell is apps/site's index.html with an empty root and its route-meta
 * markers kept (the prerender writes it to dist/app-shell.html). Its
 * data-route is "*", so index.html's inline guard lets the app render the page.
 */

export const SHELL_PATH = "/app-shell";
export const META_START = "<!--route-meta:start-->";
export const META_END = "<!--route-meta:end-->";

const SITE_NAME = "Euphoria Universe";
const OG_IMAGE = { url: "/images/brand/og-fountain.jpg", width: 1200, height: 630 };
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type PageRoute =
  | { kind: "app" }
  | { kind: "blog"; slug: string }
  | { kind: "chapter"; slug: string };

/** What a path is, when the assets have no file for it (null: a plain 404). */
export function classifyPath(pathname: string): PageRoute | null {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (/^\/(account|admin)(\/|$)/.test(p)) return { kind: "app" };
  const read = /^\/manga\/read\/([^/]+)$/.exec(p);
  if (read && SLUG.test(read[1]!) && read[1]!.length <= 120) return { kind: "app" };
  const blog = /^\/blog\/([^/]+)$/.exec(p);
  if (blog && SLUG.test(blog[1]!) && blog[1]!.length <= 80) return { kind: "blog", slug: blog[1]! };
  const chapter = /^\/manga\/chapter\/([^/]+)$/.exec(p);
  if (chapter && SLUG.test(chapter[1]!) && chapter[1]!.length <= 120) return { kind: "chapter", slug: chapter[1]! };
  return null;
}

export interface PageInfo {
  title: string;
  description: string;
  /** ISO time; articles only. */
  publishedAt?: string | null;
}

/** Anonymous lookups of published content (row-level security applies). */
export interface PublicLookup {
  blogPost(slug: string): Promise<PageInfo | null>;
  chapter(slug: string): Promise<PageInfo | null>;
}

interface BlogRow {
  title: string;
  summary: string;
  published_at: string | null;
}
interface ChapterRow {
  title: string;
  number: string | number;
  summary: string | null;
}

/**
 * Reads with the public (anon/publishable) key only: never the service key, so
 * it sees exactly what a signed-out visitor may see. Answers are kept for 60 s
 * per isolate, which bounds the database reads a busy page can cause.
 */
export class SupabasePublicLookup implements PublicLookup {
  private readonly memo = new Map<string, { at: number; value: PageInfo | null }>();

  constructor(
    private readonly cfg: { url: string; anonKey: string },
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  private async one<T>(key: string, query: string, map: (row: T) => PageInfo): Promise<PageInfo | null> {
    const hit = this.memo.get(key);
    if (hit && this.now() - hit.at < 60_000) return hit.value;
    const res = await this.fetchImpl(`${this.cfg.url}/rest/v1/${query}`, {
      headers: { apikey: this.cfg.anonKey, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`public lookup failed: ${res.status}`);
    const rows = (await res.json()) as T[];
    const value = rows.length > 0 ? map(rows[0]!) : null;
    if (this.memo.size > 500) this.memo.clear();
    this.memo.set(key, { at: this.now(), value });
    return value;
  }

  blogPost(slug: string): Promise<PageInfo | null> {
    return this.one<BlogRow>(
      `blog:${slug}`,
      `blog_posts?select=title,summary,published_at&status=eq.published&slug=eq.${encodeURIComponent(slug)}&limit=1`,
      (r) => ({ title: r.title, description: r.summary, publishedAt: r.published_at }),
    );
  }

  chapter(slug: string): Promise<PageInfo | null> {
    return this.one<ChapterRow>(
      `chapter:${slug}`,
      `manga_chapters?select=title,number,summary&slug=eq.${encodeURIComponent(slug)}&limit=1`,
      (r) => ({
        title: `Chapter ${Number(r.number)}: ${r.title}`,
        description: r.summary ?? `Read chapter ${Number(r.number)} of EUPHORIA, "${r.title}".`,
      }),
    );
  }
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function clip(s: string, n = 160): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

/** The head for a page the Worker serves from the shell. */
export function pageHead(origin: string, path: string, route: PageRoute, info: PageInfo | null): string {
  if (route.kind === "app" || info === null) {
    return [
      `<title>${SITE_NAME}</title>`,
      `<meta name="robots" content="noindex" />`,
    ].join("\n    ");
  }
  const title = `${info.title} · ${SITE_NAME}`;
  const description = clip(info.description);
  const url = `${origin}${path}`;
  const tags = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta property="og:type" content="${route.kind === "blog" ? "article" : "website"}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${origin}${OG_IMAGE.url}" />`,
    `<meta property="og:image:width" content="${OG_IMAGE.width}" />`,
    `<meta property="og:image:height" content="${OG_IMAGE.height}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
  ];
  if (route.kind === "blog" && info.publishedAt) {
    tags.push(`<meta property="article:published_time" content="${esc(info.publishedAt)}" />`);
  }
  return tags.join("\n    ");
}

/** The shell with its route-meta block replaced (null if the markers are missing). */
export function fillShell(shell: string, head: string): string | null {
  const start = shell.indexOf(META_START);
  const end = shell.indexOf(META_END);
  if (start < 0 || end < start) return null;
  return shell.slice(0, start + META_START.length) + "\n    " + head + "\n    " + shell.slice(end);
}

export interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

/**
 * Serves a page request: the static asset when there is one, otherwise the
 * decision described at the top of this file.
 */
export async function servePage(
  request: Request,
  assets: AssetFetcher,
  lookup: PublicLookup | null,
): Promise<Response> {
  const asset = await assets.fetch(request);
  if (request.method !== "GET" && request.method !== "HEAD") return asset;
  const url = new URL(request.url);
  const route = classifyPath(url.pathname);

  if (asset.status === 200 && route?.kind === "blog" && lookup !== null) {
    let live: PageInfo | null;
    try {
      live = await lookup.blogPost(route.slug);
    } catch {
      return asset; // can't tell: keep serving what was built
    }
    if (live !== null) return asset;
    // Unpublished (or renamed) since the build: the site's real 404 page.
    return assets.fetch(new Request(new URL("/__unpublished__", url.origin), { method: request.method }));
  }

  if (asset.status !== 404 || route === null) return asset;

  let info: PageInfo | null = null;
  let status = 200;
  if (route.kind !== "app") {
    if (lookup === null) return asset;
    try {
      info = route.kind === "blog" ? await lookup.blogPost(route.slug) : await lookup.chapter(route.slug);
    } catch (e) {
      // The database is unreachable: the app can't load the page either, so
      // say so honestly (crawlers retry a 503; they would drop a 404).
      console.error("page lookup failed", String(e));
      status = 503;
    }
    if (info === null && status === 200) return asset;
  }

  const shellRes = await assets.fetch(new Request(new URL(SHELL_PATH, url.origin), { method: "GET" }));
  if (!shellRes.ok) return asset;
  const html = fillShell(await shellRes.text(), pageHead(url.origin, url.pathname.replace(/\/+$/, ""), route, info));
  if (html === null) return asset;

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    // Short-lived: a post can be unpublished, and the shell changes with each deploy.
    "Cache-Control": "public, max-age=0, must-revalidate",
  });
  if (route.kind === "app" || info === null) headers.set("X-Robots-Tag", "noindex");
  if (status === 503) headers.set("Retry-After", "60");
  return new Response(request.method === "HEAD" ? null : html, { status, headers });
}
