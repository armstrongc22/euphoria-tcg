/**
 * Pure helpers for blog posts kept in the database (public.blog_posts): the
 * row ↔ BlogPost mapping, defensive parsing of the JSON columns, ordering and
 * the docket neighbours. No DOM, no network, so it is unit-tested directly
 * (test/blog-logic.test.ts).
 *
 * The JSON shapes are exactly the BlogPost types in posts.ts plus the image
 * block. A malformed block, card or link is dropped rather than rendered
 * broken; the editor's validation (platform/admin/blogEditorLogic.ts) keeps
 * malformed data from being saved in the first place.
 */
import type { BlogBlock, BlogCta, BlogCtaLink, BlogPost, BlogTone, FeaturedCard } from "./posts";

export const BLOG_TONES: readonly BlogTone[] = ["gold", "blue", "green", "red", "white", "purple"];

/** Same rule as the table's CHECK: lowercase words joined by single hyphens. */
export const BLOG_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type BlogStatus = "draft" | "published";

/** public.blog_posts as PostgREST returns it (JSON columns arrive parsed). */
export interface BlogPostRow {
  id: string;
  slug: string;
  number: number;
  title: string;
  eyebrow: string | null;
  tone: string;
  summary: string | null;
  kind: string;
  blocks: unknown;
  cta: unknown;
  featured_cards: unknown;
  cover_asset_id: string | null;
  status?: BlogStatus;
  published_at: string | null;
  source_doc: string | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

/** The columns the public pages read (published rows only, under RLS). */
export const PUBLIC_POST_COLUMNS =
  "id,slug,number,title,eyebrow,tone,summary,kind,blocks,cta,featured_cards,cover_asset_id,published_at,source_doc";

/** The writable content columns (status and published_at are changed separately). */
export interface BlogPostContent {
  slug: string;
  number: number;
  title: string;
  eyebrow: string;
  tone: BlogTone;
  summary: string;
  kind: "article" | "restricted";
  blocks: BlogBlock[];
  cta: BlogCta | null;
  featured_cards: FeaturedCard[];
  cover_asset_id: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export function isBlogTone(v: unknown): v is BlogTone {
  return typeof v === "string" && (BLOG_TONES as readonly string[]).includes(v);
}

/** One body block, or null when it isn't a well-formed block. */
export function parseBlock(v: unknown): BlogBlock | null {
  if (!isObj(v)) return null;
  const kind = v["kind"];
  if (kind === "p" || kind === "h2" || kind === "pull") {
    const text = str(v["text"]);
    return text !== undefined && text.trim() !== "" ? { kind, text } : null;
  }
  if (kind === "img") {
    const asset = str(v["asset"]);
    const alt = str(v["alt"]);
    if (asset === undefined || asset.trim() === "" || alt === undefined) return null;
    const caption = str(v["caption"]);
    return caption !== undefined && caption.trim() !== "" ? { kind, asset, alt, caption } : { kind, asset, alt };
  }
  return null;
}

export function parseBlocks(v: unknown): BlogBlock[] {
  if (!Array.isArray(v)) return [];
  return v.map(parseBlock).filter((b): b is BlogBlock => b !== null);
}

/** A CTA destination: the beta, or an internal path ("/cards?faction=Dwarf"). */
export function isCtaDestination(v: unknown): v is BlogCtaLink["to"] {
  return v === "beta" || (typeof v === "string" && /^\/(?!\/)[^\s\\]*$/.test(v));
}

export function parseCta(v: unknown): BlogCta | undefined {
  if (!isObj(v)) return undefined;
  const headline = str(v["headline"]);
  if (headline === undefined || headline.trim() === "") return undefined;
  const links: BlogCtaLink[] = [];
  for (const l of Array.isArray(v["links"]) ? v["links"] : []) {
    if (!isObj(l)) continue;
    const label = str(l["label"]);
    const to = l["to"];
    if (label === undefined || label.trim() === "" || !isCtaDestination(to)) continue;
    links.push(l["primary"] === true ? { label, to, primary: true } : { label, to });
  }
  const body = str(v["body"]);
  return body !== undefined && body.trim() !== "" ? { headline, body, links } : { headline, links };
}

export function parseFeaturedCards(v: unknown): FeaturedCard[] {
  if (!Array.isArray(v)) return [];
  const out: FeaturedCard[] = [];
  for (const f of v) {
    if (!isObj(f)) continue;
    const name = str(f["name"]);
    if (name === undefined || name.trim() === "") continue;
    const anchor = str(f["anchor"]);
    out.push({
      name,
      ...(anchor !== undefined && anchor !== "" ? { anchor } : {}),
      ...(f["loreException"] === true ? { loreException: true as const } : {}),
    });
  }
  return out;
}

/**
 * A database row as the BlogPost the pages render, or null when the row can't
 * be shown (bad slug, tone or kind). Mirrors posts.ts: a restricted entry has
 * no blocks and no cards; empty card lists and a missing CTA are left out.
 */
export function rowToPost(row: BlogPostRow): BlogPost | null {
  if (!isObj(row as unknown)) return null;
  if (typeof row.slug !== "string" || !BLOG_SLUG_RE.test(row.slug)) return null;
  if (typeof row.title !== "string" || row.title.trim() === "") return null;
  if (!isBlogTone(row.tone)) return null;
  if (row.kind !== "article" && row.kind !== "restricted") return null;
  const number = Number(row.number);
  if (!Number.isInteger(number) || number <= 0) return null;
  const restricted = row.kind === "restricted";
  const featured = restricted ? [] : parseFeaturedCards(row.featured_cards);
  const cta = parseCta(row.cta);
  return {
    id: row.id,
    slug: row.slug,
    number,
    title: row.title,
    eyebrow: row.eyebrow ?? "",
    tone: row.tone,
    summary: row.summary ?? "",
    sourceDoc: row.source_doc ?? "",
    kind: row.kind,
    ...(restricted ? {} : { blocks: parseBlocks(row.blocks) }),
    ...(cta !== undefined ? { cta } : {}),
    ...(featured.length > 0 ? { featuredCards: featured } : {}),
    coverAssetId: row.cover_asset_id ?? null,
    publishedAt: row.published_at ?? null,
  };
}

/** Rows → posts in docket order, dropping any that can't be shown. */
export function rowsToPosts(rows: readonly BlogPostRow[]): BlogPost[] {
  return sortPosts(rows.map(rowToPost).filter((p): p is BlogPost => p !== null));
}

/** A BlogPost as the table's content columns (seeding, tests). */
export function postToContent(post: BlogPost): BlogPostContent {
  const restricted = post.kind === "restricted";
  return {
    slug: post.slug,
    number: post.number,
    title: post.title,
    eyebrow: post.eyebrow,
    tone: post.tone,
    summary: post.summary,
    kind: post.kind,
    blocks: restricted ? [] : [...(post.blocks ?? [])],
    cta: post.cta ?? null,
    featured_cards: restricted ? [] : [...(post.featuredCards ?? [])],
    cover_asset_id: post.coverAssetId ?? null,
  };
}

/** Docket order: by entry number. */
export function sortPosts(posts: readonly BlogPost[]): BlogPost[] {
  return [...posts].sort((a, b) => a.number - b.number);
}

/** The previous and next entries around `slug` in a docket-ordered list. */
export function neighbours(
  posts: readonly BlogPost[],
  slug: string,
): { prev: BlogPost | undefined; next: BlogPost | undefined } {
  const i = posts.findIndex((p) => p.slug === slug);
  if (i === -1) return { prev: undefined, next: undefined };
  return { prev: posts[i - 1], next: posts[i + 1] };
}

/** Adds or replaces one post in a docket-ordered list. */
export function withPost(posts: readonly BlogPost[], post: BlogPost): BlogPost[] {
  return sortPosts([...posts.filter((p) => p.slug !== post.slug), post]);
}

/** The newest entry that can be read (never the restricted file): it leads /blog. */
export function leadPost(posts: readonly BlogPost[]): BlogPost | undefined {
  return [...posts].filter((p) => p.kind === "article").sort((a, b) => b.number - a.number)[0];
}

/**
 * Public URL of a blog image or cover: the Worker's public media route, which
 * serves an asset once a published post uses it (same form as the chapter
 * covers' publicMediaUrl in platform/api.ts).
 */
export function blogImageUrl(assetId: string): string {
  return `/media/p/${assetId}`;
}

/** Every media asset a post uses (cover first, then body images). */
export function postAssetIds(post: Pick<BlogPost, "coverAssetId" | "blocks">): string[] {
  const ids = [post.coverAssetId ?? null, ...(post.blocks ?? []).map((b) => (b.kind === "img" ? b.asset : null))];
  return [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))];
}
