/**
 * Search and sharing metadata for every public route, in one table. The same
 * table drives three things, so they can never disagree:
 *   - the prerendered HTML (scripts/prerender.ts writes each route's <head>),
 *   - the client-side <head> updates on navigation (seo/RouteMeta.tsx),
 *   - the XML sitemap (also written by the prerender step).
 *
 * Adding a section later (the planned lore encyclopedia, for instance) means
 * adding a route family here: a matcher that returns PageMeta for its paths and
 * a list of its paths for the sitemap. Nothing else needs to change.
 *
 * The blog's part takes its post list as input: posts.ts with the manga
 * platform off; with it on, the published posts the prerender read at build
 * time, or (in the browser) the ones this page load has read. `null` means the
 * list isn't known: /blog is then described without its entries, and a post
 * path is left to its page.
 */
import { knownBlogPosts } from "../blog/blogData";
import type { BlogPost } from "../blog/posts";
import { EXTERNAL_LINKS } from "../siteConfig";
import { MANGA_PLATFORM_ENABLED } from "../platform/flags";

export const SITE_URL = "https://euphoriauniverse.com";
export const SITE_NAME = "Euphoria Universe";
export const BRAND = "EUPHORIA";

/** The fountain at rest: the site's default sharing image. */
const DEFAULT_IMAGE = {
  url: `${SITE_URL}/images/brand/og-fountain.jpg`,
  width: 1200,
  height: 630,
  alt: "EUPHORIA, carved over the Black Water Fountain: a stone monolith with four lights over dark water",
};

export type JsonLd = Readonly<Record<string, unknown>>;

export interface PageMeta {
  /** The full <title>. */
  readonly title: string;
  readonly description: string;
  /** Absolute canonical URL. */
  readonly canonical: string;
  readonly type: "website" | "article";
  readonly image: { readonly url: string; readonly width: number; readonly height: number; readonly alt: string };
  /** Keep out of search results (the not-found page, private pages). */
  readonly noindex: boolean;
  readonly jsonLd: readonly JsonLd[];
}

const abs = (path: string): string => `${SITE_URL}${path === "/" ? "/" : path}`;

const ORGANIZATION: JsonLd = {
  "@type": "Organization",
  "@id": `${SITE_URL}/#organization`,
  name: BRAND,
  alternateName: SITE_NAME,
  url: `${SITE_URL}/`,
  logo: `${SITE_URL}/icon-512.png`,
  ...(EXTERNAL_LINKS.length > 0 ? { sameAs: EXTERNAL_LINKS.map((l) => l.href) } : {}),
};

function graph(...nodes: JsonLd[]): JsonLd {
  return { "@context": "https://schema.org", "@graph": nodes };
}

function breadcrumbs(trail: ReadonlyArray<readonly [name: string, path: string]>): JsonLd {
  return {
    "@type": "BreadcrumbList",
    itemListElement: [["Home", "/"] as const, ...trail].map(([name, path], i) => ({
      "@type": "ListItem",
      position: i + 1,
      name,
      item: abs(path),
    })),
  };
}

function page(path: string, title: string, description: string, extra: JsonLd[] = [], trail?: string): PageMeta {
  return {
    title,
    description,
    canonical: abs(path),
    type: "website",
    image: DEFAULT_IMAGE,
    noindex: false,
    jsonLd: [graph(ORGANIZATION, ...(trail !== undefined ? [breadcrumbs([[trail, path]])] : []), ...extra)],
  };
}

/** Static public routes, in sitemap order. */
/** The blog's posts, or null when they aren't known (see the module comment). */
export type BlogPostList = readonly BlogPost[] | null;

const STATIC: ReadonlyArray<{ path: string; meta: (posts: BlogPostList) => PageMeta }> = [
  {
    path: "/",
    meta: () => ({
      ...page(
        "/",
        `${SITE_NAME} · Manga, trading card game and dark-fantasy lore`,
        "Enter EUPHORIA through the Black Water Fountain: a dark-fantasy universe of a manga in production, a free trading card game, a world atlas and its chronicle.",
        [{ "@type": "WebSite", "@id": `${SITE_URL}/#website`, name: SITE_NAME, url: `${SITE_URL}/`, publisher: { "@id": `${SITE_URL}/#organization` } }],
      ),
    }),
  },
  {
    path: "/manga",
    meta: () =>
      page(
        "/manga",
        `The ${BRAND} manga, in production · ${SITE_NAME}`,
        "EUPHORIA is a serialized dark-fantasy manga in production. Join the Founder List for the Kickstarter, support it through the shop and follow its development.",
        [
          {
            "@type": "ComicSeries",
            name: BRAND,
            url: abs("/manga"),
            description: "A serialized dark-fantasy manga built around five warring factions and their power systems.",
            publisher: { "@id": `${SITE_URL}/#organization` },
          },
        ],
        "Manga",
      ),
  },
  {
    path: "/shop",
    meta: () =>
      page(
        "/shop",
        `Official ${BRAND} merchandise · ${SITE_NAME}`,
        "Official EUPHORIA apparel and merchandise. Every purchase helps fund the manga's production.",
        [],
        "Shop",
      ),
  },
  {
    path: "/blog",
    meta: (posts) => blogIndexMeta(posts),
  },
  {
    path: "/play",
    meta: () =>
      page(
        "/play",
        `Play the free ${BRAND} trading card game · ${SITE_NAME}`,
        "The EUPHORIA TCG is live and free to play in your browser. Build a deck from the universe's factions and play a full match against the live rules engine.",
        [
          {
            "@type": "VideoGame",
            name: `${BRAND} Trading Card Game`,
            url: abs("/play"),
            genre: "Trading card game",
            gamePlatform: "Web browser",
            applicationCategory: "Game",
            offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
            publisher: { "@id": `${SITE_URL}/#organization` },
          },
        ],
        "Free TCG",
      ),
  },
  {
    path: "/cards",
    meta: () =>
      page(
        "/cards",
        `${BRAND} card archive: every card and faction · ${SITE_NAME}`,
        "Browse every card in the EUPHORIA trading card game by faction, with the art and details of each card from the universe's warring factions.",
        [],
        "Cards",
      ),
  },
  {
    path: "/atlas",
    meta: () =>
      page(
        "/atlas",
        `The ${BRAND} world atlas, in 3D · ${SITE_NAME}`,
        "Fly over the world of EUPHORIA in 3D: its cities, territories and drowned ruins, every place to visit and read about.",
        [],
        "World atlas",
      ),
  },
  {
    path: "/atlas/vintage",
    meta: () =>
      page(
        "/atlas/vintage",
        `The ${BRAND} vintage map · ${SITE_NAME}`,
        "The known world of EUPHORIA on an aged, hand-lettered map, with a gazetteer of every city, territory and sunken ruin.",
        [],
        "Vintage map",
      ),
  },
];

/** /blog: the chronicle, listing its readable entries when the posts are known. */
export function blogIndexMeta(posts: BlogPostList): PageMeta {
  return page(
    "/blog",
    `The ${BRAND} chronicle: lore and development · ${SITE_NAME}`,
    "Founder's letters, faction files and development updates from the EUPHORIA universe.",
    [
      {
        "@type": "Blog",
        name: `The ${BRAND} chronicle`,
        url: abs("/blog"),
        publisher: { "@id": `${SITE_URL}/#organization` },
        ...(posts === null
          ? {}
          : {
              blogPost: posts
                .filter((p) => p.kind === "article")
                .map((p) => ({
                  "@type": "BlogPosting",
                  headline: p.title,
                  url: abs(`/blog/${p.slug}`),
                })),
            }),
      },
    ],
    "Blog",
  );
}

/** One entry's metadata (also used by the dashboard's preview of a post's search listing). */
export function postMeta(post: BlogPost): PageMeta {
  const path = `/blog/${post.slug}`;
  const description = post.summary.length > 160 ? `${post.summary.slice(0, 157).trimEnd()}…` : post.summary;
  const restricted = post.kind === "restricted";
  return {
    title: `${post.title} · ${SITE_NAME}`,
    description,
    canonical: abs(path),
    type: "article",
    image: DEFAULT_IMAGE,
    noindex: false,
    jsonLd: [
      graph(
        ORGANIZATION,
        breadcrumbs([
          ["Blog", "/blog"],
          [post.title, path],
        ]),
        {
          "@type": restricted ? "WebPage" : "BlogPosting",
          headline: post.title,
          description,
          url: abs(path),
          mainEntityOfPage: abs(path),
          image: DEFAULT_IMAGE.url,
          ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
          author: { "@id": `${SITE_URL}/#organization` },
          publisher: { "@id": `${SITE_URL}/#organization` },
          isPartOf: { "@type": "Blog", url: abs("/blog") },
        },
      ),
    ],
  };
}

/** A page kept out of search (accounts, admin, the reader): titled, never indexed. */
function privatePage(title: string): PageMeta {
  return { ...NOT_FOUND_META, title: `${title} · ${SITE_NAME}`, description: `${title} on ${SITE_NAME}.` };
}

/**
 * The manga platform's routes (only when VITE_MANGA_PLATFORM=1). Public pages
 * are indexable; accounts, admin and the full-screen reader are not. A chapter
 * page gets its own canonical URL; its chapter-specific title, description and
 * sharing image come with the platform's launch work (served by the Worker).
 * Returns undefined for paths that aren't the platform's.
 */
function platformMeta(path: string): PageMeta | undefined {
  const manga = `the ${BRAND} manga`;
  switch (path) {
    case "/manga":
      return page(
        "/manga",
        `Read ${manga} · ${SITE_NAME}`,
        "Read EUPHORIA, a serialized dark-fantasy manga of five warring factions: start with the free chapters, then follow every new chapter with Premium.",
        [
          {
            "@type": "ComicSeries",
            name: BRAND,
            url: abs("/manga"),
            description: "A serialized dark-fantasy manga built around five warring factions and their power systems.",
            publisher: { "@id": `${SITE_URL}/#organization` },
          },
        ],
        "Manga",
      );
    case "/manga/chapters":
      return page("/manga/chapters", `Every chapter of ${manga} · ${SITE_NAME}`, "Every published chapter of the EUPHORIA manga, in reading order, with which are free to read and which are Premium.", [], "Chapters");
    case "/premium":
      return page("/premium", `${BRAND} Premium · ${SITE_NAME}`, "EUPHORIA Premium: read every chapter of the manga as it is released, and support the series directly.", [], "Premium");
    case "/roadmap":
      return page("/roadmap", `The ${BRAND} roadmap · ${SITE_NAME}`, "What is coming next for the EUPHORIA manga, the trading card game and the universe around them.", [], "Roadmap");
    case "/terms":
      return page("/terms", `Terms of use · ${SITE_NAME}`, "The terms of use for Euphoria Universe accounts, the EUPHORIA manga reader and the site.", [], "Terms");
    case "/privacy":
      return page("/privacy", `Privacy policy · ${SITE_NAME}`, "How Euphoria Universe collects, uses and protects personal data, and the choices readers have.", [], "Privacy");
    case "/subscription-terms":
      return page("/subscription-terms", `Subscription terms · ${SITE_NAME}`, "The terms for EUPHORIA Premium: billing, renewal, cancellation and refunds.", [], "Subscription terms");
  }
  if (path === "/account" || path.startsWith("/account/")) return privatePage("Account");
  if (path === "/admin" || path.startsWith("/admin/")) return privatePage("Admin");
  if (path.startsWith("/manga/read/")) return privatePage("Reader");
  if (/^\/manga\/chapter\/[^/]+$/.test(path)) {
    return page(path, `The ${BRAND} manga: chapter · ${SITE_NAME}`, "A chapter of EUPHORIA, the serialized dark-fantasy manga: its summary, its pages and where it sits in the story.", [], "Chapter");
  }
  return undefined;
}

export const NOT_FOUND_META: PageMeta = {
  title: `Not found · ${SITE_NAME}`,
  description: "This page doesn't exist.",
  canonical: `${SITE_URL}/`,
  type: "website",
  image: DEFAULT_IMAGE,
  noindex: true,
  jsonLd: [],
};

/** Strip a trailing slash (but keep "/") so /blog/ and /blog match the same entry. */
export function normalizePath(pathname: string): string {
  const p = pathname.split(/[?#]/)[0] ?? "/";
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p || "/";
}

/**
 * The metadata for a path: a PageMeta, NOT_FOUND_META for a path the site
 * doesn't have, or null for a path whose page sets its own (a blog post while
 * the post list isn't known; the manga platform's chapter pages later).
 *
 * `posts` is the blog's list (see the module comment); it defaults to the
 * posts this page load knows: posts.ts with the platform off, the published
 * posts read so far with it on.
 */
export function metaFor(pathname: string, posts: BlogPostList = knownBlogPosts()): PageMeta | null {
  const path = normalizePath(pathname);
  if (MANGA_PLATFORM_ENABLED) {
    const platform = platformMeta(path);
    if (platform !== undefined) return platform;
  }
  const entry = STATIC.find((r) => r.path === path);
  if (entry !== undefined) return entry.meta(posts);
  const blog = /^\/blog\/([^/]+)$/.exec(path);
  if (blog !== null) {
    if (posts === null) return null;
    const slug = safeDecode(blog[1] ?? "");
    const post = posts.find((p) => p.slug === slug);
    return post !== undefined ? postMeta(post) : NOT_FOUND_META;
  }
  return NOT_FOUND_META;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Every indexable public path, for the prerender step and the sitemap. Without
 * a post list (null) the posts' own pages are left out.
 */
export function publicPaths(posts: BlogPostList = knownBlogPosts()): string[] {
  return [...STATIC.map((r) => r.path), ...(posts ?? []).map((p) => `/blog/${p.slug}`)];
}
