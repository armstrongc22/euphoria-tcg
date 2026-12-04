/**
 * Pure logic for the dashboard's blog editor (no DOM, no network; tested in
 * test/blog-editor-logic.test.ts): the form a post is edited as, the body's
 * block operations, and validation into the table's content columns.
 *
 * The limits are the editor's: the table's CHECKs (slug, number, title,
 * eyebrow, summary, tone, kind, and a restricted entry carrying no blocks or
 * cards) remain the authority, and the other limits only keep a post sane.
 */
import {
  BLOG_SLUG_RE,
  isCtaDestination,
  parseBlocks,
  parseCta,
  parseFeaturedCards,
  type BlogPostContent,
  type BlogPostRow,
  type BlogStatus,
} from "../../blog/blogLogic";
import type { BlogBlock, BlogCta, BlogCtaLink, BlogPost, BlogTone, FeaturedCard } from "../../blog/posts";
import { charLen, slugify } from "./adminLogic";

export const BLOG_LIMITS = {
  slug: 80,
  title: 160,
  eyebrow: 80,
  summary: 400,
  paragraph: 6000,
  heading: 160,
  pull: 400,
  alt: 300,
  caption: 300,
  blocks: 300,
  featured: 8,
  ctaHeadline: 120,
  ctaBody: 400,
  ctaLinks: 3,
  linkLabel: 60,
  linkPath: 200,
  number: 9999,
} as const;

export const BLOG_STATUS_LABEL: Record<BlogStatus, string> = { draft: "Draft", published: "Published" };

/** The entry tones, as the dashboard's swatches show them (colours as in pages/blog.css). */
export const TONE_SWATCHES: ReadonlyArray<{ tone: BlogTone; label: string; color: string }> = [
  { tone: "gold", label: "Gold", color: "#c9a66b" },
  { tone: "blue", label: "Blue", color: "#7fa7dc" },
  { tone: "green", label: "Green", color: "#6fcf97" },
  { tone: "red", label: "Red", color: "#e0695d" },
  { tone: "white", label: "White", color: "#c6d4de" },
  { tone: "purple", label: "Purple", color: "#9d82e6" },
];

// ── The form ─────────────────────────────────────────────────────────────────

export type TextBlockKind = "p" | "h2" | "pull";
export type BlockKind = TextBlockKind | "img";

/** A body block being edited. `key` only identifies it in the editor; it is never saved. */
export type BlockDraft =
  | { readonly key: string; readonly kind: TextBlockKind; readonly text: string }
  | { readonly key: string; readonly kind: "img"; readonly asset: string | null; readonly alt: string; readonly caption: string };

export interface FeaturedDraft {
  readonly key: string;
  readonly name: string;
  /** "" = beside the lead paragraph, else the exact text of one of the post's headings. */
  readonly anchor: string;
  readonly loreException: boolean;
}

export interface LinkDraft {
  readonly key: string;
  readonly label: string;
  readonly dest: "beta" | "path";
  readonly path: string;
  readonly primary: boolean;
}

export interface BlogForm {
  title: string;
  slug: string;
  number: string;
  eyebrow: string;
  tone: BlogTone;
  summary: string;
  kind: "article" | "restricted";
  coverAssetId: string | null;
  blocks: BlockDraft[];
  featured: FeaturedDraft[];
  ctaHeadline: string;
  ctaBody: string;
  ctaLinks: LinkDraft[];
}

export const BLOCK_LABEL: Record<BlockKind, string> = {
  p: "Paragraph",
  h2: "Heading",
  pull: "Pull quote",
  img: "Image",
};

let keySeq = 0;
/** A key for a new block, card or link (unique within this page load). */
export function draftKey(prefix = "k"): string {
  keySeq += 1;
  return `${prefix}${keySeq}`;
}

export function newBlock(kind: BlockKind): BlockDraft {
  return kind === "img"
    ? { key: draftKey("b"), kind, asset: null, alt: "", caption: "" }
    : { key: draftKey("b"), kind, text: "" };
}

export function newFeatured(): FeaturedDraft {
  return { key: draftKey("f"), name: "", anchor: "", loreException: false };
}

export function newLink(): LinkDraft {
  return { key: draftKey("l"), label: "", dest: "path", path: "/", primary: false };
}

/** A new post: the next free entry number and one empty paragraph to start writing in. */
export function emptyBlogForm(nextNumber: number): BlogForm {
  return {
    title: "",
    slug: "",
    number: String(nextNumber),
    eyebrow: "",
    tone: "gold",
    summary: "",
    kind: "article",
    coverAssetId: null,
    blocks: [newBlock("p")],
    featured: [],
    ctaHeadline: "",
    ctaBody: "",
    ctaLinks: [],
  };
}

function blockToDraft(b: BlogBlock): BlockDraft {
  return b.kind === "img"
    ? { key: draftKey("b"), kind: "img", asset: b.asset, alt: b.alt, caption: b.caption ?? "" }
    : { key: draftKey("b"), kind: b.kind, text: b.text };
}

/** A saved row as the form (anything malformed in its JSON is left out). */
export function rowToForm(row: BlogPostRow): BlogForm {
  const cta = parseCta(row.cta);
  return {
    title: row.title,
    slug: row.slug,
    number: String(row.number),
    eyebrow: row.eyebrow ?? "",
    tone: (TONE_SWATCHES.some((t) => t.tone === row.tone) ? row.tone : "gold") as BlogTone,
    summary: row.summary ?? "",
    kind: row.kind === "restricted" ? "restricted" : "article",
    coverAssetId: row.cover_asset_id ?? null,
    blocks: parseBlocks(row.blocks).map(blockToDraft),
    featured: parseFeaturedCards(row.featured_cards).map((f) => ({
      key: draftKey("f"),
      name: f.name,
      anchor: f.anchor ?? "",
      loreException: f.loreException === true,
    })),
    ctaHeadline: cta?.headline ?? "",
    ctaBody: cta?.body ?? "",
    ctaLinks: (cta?.links ?? []).map((l) => ({
      key: draftKey("l"),
      label: l.label,
      dest: l.to === "beta" ? "beta" : "path",
      path: l.to === "beta" ? "/" : l.to,
      primary: l.primary === true,
    })),
  };
}

/** True when two forms would save the same post (editor keys don't count). */
export function sameForm(a: BlogForm, b: BlogForm): boolean {
  const strip = (f: BlogForm) =>
    JSON.stringify({
      ...f,
      blocks: f.blocks.map(({ key: _k, ...rest }) => rest),
      featured: f.featured.map(({ key: _k, ...rest }) => rest),
      ctaLinks: f.ctaLinks.map(({ key: _k, ...rest }) => rest),
    });
  return strip(a) === strip(b);
}

// ── Body blocks ──────────────────────────────────────────────────────────────

/** Inserts a new block of `kind` at `at` (default: the end). */
export function addBlock(blocks: readonly BlockDraft[], kind: BlockKind, at: number = blocks.length): BlockDraft[] {
  const i = Math.max(0, Math.min(at, blocks.length));
  return [...blocks.slice(0, i), newBlock(kind), ...blocks.slice(i)];
}

/** Moves the block at `index` up (-1) or down (+1); out of range leaves the order unchanged. */
export function moveBlock<T>(blocks: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= blocks.length || to < 0 || to >= blocks.length) return [...blocks];
  const next = [...blocks];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item as T);
  return next;
}

export function removeBlock<T>(blocks: readonly T[], index: number): T[] {
  return blocks.filter((_, i) => i !== index);
}

/** The editable fields of a block (a text block uses `text`; an image the others). */
export type BlockPatch = Partial<{ text: string; asset: string | null; alt: string; caption: string }>;

/** Replaces fields of the block at `index` (its kind and key are kept). */
export function updateBlock(blocks: readonly BlockDraft[], index: number, patch: BlockPatch): BlockDraft[] {
  return blocks.map((b, i) => (i === index ? ({ ...b, ...patch } as BlockDraft) : b));
}

/** The post's section headings (the anchors a featured card can follow), in order, once each. */
export function headingsOf(blocks: readonly BlockDraft[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind !== "h2") continue;
    const t = b.text.trim();
    if (t !== "" && !out.includes(t)) out.push(t);
  }
  return out;
}

/** The next entry number: one past the highest in use (1 for the first post). */
export function nextFreeNumber(numbers: readonly number[]): number {
  return numbers.reduce((m, n) => (Number.isFinite(n) && n > m ? n : m), 0) + 1;
}

export function suggestBlogSlug(title: string): string {
  return slugify(title, BLOG_LIMITS.slug);
}

// ── Form → post ──────────────────────────────────────────────────────────────

const TEXT_LIMIT: Record<TextBlockKind, number> = {
  p: BLOG_LIMITS.paragraph,
  h2: BLOG_LIMITS.heading,
  pull: BLOG_LIMITS.pull,
};

/** The body as saved: empty text blocks and images not yet uploaded are left out. */
export function draftBlocks(blocks: readonly BlockDraft[]): BlogBlock[] {
  const out: BlogBlock[] = [];
  for (const b of blocks) {
    if (b.kind === "img") {
      if (b.asset === null) continue;
      const caption = b.caption.trim();
      out.push(caption !== "" ? { kind: "img", asset: b.asset, alt: b.alt.trim(), caption } : { kind: "img", asset: b.asset, alt: b.alt.trim() });
    } else {
      const text = b.text.trim();
      if (text !== "") out.push({ kind: b.kind, text });
    }
  }
  return out;
}

function linkTo(l: LinkDraft): BlogCtaLink["to"] | null {
  if (l.dest === "beta") return "beta";
  const path = l.path.trim();
  return isCtaDestination(path) && path !== "beta" ? path : null;
}

/** The call to action as saved, or null when it has no headline. */
export function draftCta(form: Pick<BlogForm, "ctaHeadline" | "ctaBody" | "ctaLinks">): BlogCta | null {
  const headline = form.ctaHeadline.trim();
  if (headline === "") return null;
  const links: BlogCtaLink[] = [];
  for (const l of form.ctaLinks) {
    const label = l.label.trim();
    const to = linkTo(l);
    if (label === "" || to === null) continue;
    links.push(l.primary ? { label, to, primary: true } : { label, to });
  }
  const body = form.ctaBody.trim();
  return body !== "" ? { headline, body, links } : { headline, links };
}

export function draftFeatured(featured: readonly FeaturedDraft[]): FeaturedCard[] {
  return featured
    .filter((f) => f.name.trim() !== "")
    .map((f) => ({
      name: f.name.trim(),
      ...(f.anchor !== "" ? { anchor: f.anchor } : {}),
      ...(f.loreException ? { loreException: true as const } : {}),
    }));
}

/**
 * The form as the public page would show it, for the dashboard's preview:
 * lenient (whatever is filled in), never throws.
 */
export function formToPost(form: BlogForm): BlogPost {
  const article = form.kind === "article";
  const featured = article ? draftFeatured(form.featured) : [];
  const cta = draftCta(form);
  const number = Number(form.number);
  return {
    slug: form.slug.trim() || "preview",
    number: Number.isInteger(number) && number > 0 ? number : 0,
    title: form.title.trim() || "Untitled",
    eyebrow: form.eyebrow.trim(),
    tone: form.tone,
    summary: form.summary.trim(),
    sourceDoc: "",
    kind: form.kind,
    ...(article ? { blocks: draftBlocks(form.blocks) } : {}),
    ...(cta !== null ? { cta } : {}),
    ...(featured.length > 0 ? { featuredCards: featured } : {}),
    coverAssetId: form.coverAssetId,
  };
}

// ── Validation ───────────────────────────────────────────────────────────────

export interface BlockError {
  text?: string;
  image?: string;
  alt?: string;
  caption?: string;
}

export interface BlogFormErrors {
  title?: string;
  slug?: string;
  number?: string;
  eyebrow?: string;
  summary?: string;
  /** The body as a whole (e.g. nothing to publish). */
  body?: string;
  /** Per block, by its editor key. */
  blocks?: Record<string, BlockError>;
  featuredList?: string;
  /** Per featured card, by its editor key. */
  featured?: Record<string, { name?: string; anchor?: string }>;
  ctaHeadline?: string;
  ctaBody?: string;
  ctaLinks?: string;
  /** Per CTA link, by its editor key. */
  links?: Record<string, { label?: string; path?: string }>;
}

export interface BlogValidationContext {
  /** "publish" also applies to saving a post that is already live. */
  intent: "draft" | "publish";
  /** Whether a card with exactly this name exists (@euphoria/core/cards). */
  isCard: (name: string) => boolean;
  /** Other posts' slugs and numbers (never this post's own). */
  takenSlugs?: ReadonlySet<string>;
  takenNumbers?: ReadonlySet<number>;
}

export type BlogValidation =
  | { ok: true; payload: BlogPostContent }
  | { ok: false; errors: BlogFormErrors; count: number };

const over = (s: string, max: number): string | undefined =>
  charLen(s) > max ? `Too long: ${charLen(s)} characters (the limit is ${max}).` : undefined;

/** Counts the messages in an errors object (nested records included). */
export function countErrors(errors: BlogFormErrors): number {
  let n = 0;
  for (const v of Object.values(errors)) {
    if (typeof v === "string") n += 1;
    else if (v && typeof v === "object") {
      for (const inner of Object.values(v as Record<string, Record<string, string | undefined>>)) {
        n += Object.values(inner).filter((x) => typeof x === "string").length;
      }
    }
  }
  return n;
}

export function validateBlogForm(form: BlogForm, ctx: BlogValidationContext): BlogValidation {
  const e: BlogFormErrors = {};
  const publishing = ctx.intent === "publish";
  const article = form.kind === "article";

  const title = form.title.trim();
  if (title === "") e.title = "Give the post a title.";
  else e.title = over(title, BLOG_LIMITS.title);

  const slug = form.slug.trim();
  if (slug === "") e.slug = "Add a slug: it's the post's address, /blog/<slug>.";
  else if (charLen(slug) > BLOG_LIMITS.slug) e.slug = over(slug, BLOG_LIMITS.slug);
  else if (!BLOG_SLUG_RE.test(slug)) e.slug = "Use lowercase letters and numbers joined by single hyphens, e.g. the-dwarves.";
  else if (ctx.takenSlugs?.has(slug)) e.slug = "Another post already uses this slug.";

  const numText = form.number.trim();
  const number = Number(numText);
  if (!/^\d+$/.test(numText) || !Number.isInteger(number) || number < 1 || number > BLOG_LIMITS.number) {
    e.number = `Use a whole number from 1 to ${BLOG_LIMITS.number}.`;
  } else if (ctx.takenNumbers?.has(number)) {
    e.number = `Entry ${number} is already another post's number.`;
  }

  const eyebrow = form.eyebrow.trim();
  e.eyebrow = over(eyebrow, BLOG_LIMITS.eyebrow);

  const summary = form.summary.trim();
  if (charLen(summary) > BLOG_LIMITS.summary) e.summary = over(summary, BLOG_LIMITS.summary);
  else if (publishing && summary === "") e.summary = "A published post needs a summary: it's the dek and the search description.";

  // Body (articles only: a restricted entry saves none).
  const blockErrors: Record<string, BlockError> = {};
  if (article) {
    if (form.blocks.length > BLOG_LIMITS.blocks) e.body = `Too many blocks (the limit is ${BLOG_LIMITS.blocks}).`;
    for (const b of form.blocks) {
      const be: BlockError = {};
      if (b.kind === "img") {
        if (b.asset === null) be.image = "Upload an image, or delete this block.";
        if (b.alt.trim() === "") be.alt = "Describe the image for readers who can't see it.";
        else be.alt = over(b.alt.trim(), BLOG_LIMITS.alt);
        be.caption = over(b.caption.trim(), BLOG_LIMITS.caption);
      } else {
        be.text = over(b.text.trim(), TEXT_LIMIT[b.kind]);
      }
      const clean = Object.fromEntries(Object.entries(be).filter(([, v]) => v !== undefined)) as BlockError;
      if (Object.keys(clean).length > 0) blockErrors[b.key] = clean;
    }
    if (publishing && !form.blocks.some((b) => b.kind === "p" && b.text.trim() !== "")) {
      e.body = "Write at least one paragraph before publishing.";
    }
  }

  // Featured cards (articles only).
  const featuredErrors: Record<string, { name?: string; anchor?: string }> = {};
  if (article) {
    const headings = headingsOf(form.blocks);
    const seen = new Set<string>();
    const named = form.featured.filter((f) => f.name.trim() !== "" || f.anchor !== "" || f.loreException);
    if (named.length > BLOG_LIMITS.featured) e.featuredList = `Feature at most ${BLOG_LIMITS.featured} cards.`;
    for (const f of form.featured) {
      const name = f.name.trim();
      const fe: { name?: string; anchor?: string } = {};
      if (name === "") {
        if (f.anchor !== "" || f.loreException) fe.name = "Choose a card, or remove this row.";
      } else if (!ctx.isCard(name)) {
        fe.name = "No card has exactly this name. Pick one from the list.";
      } else if (seen.has(name)) {
        fe.name = "This card is already featured.";
      }
      seen.add(name);
      if (f.anchor !== "" && !headings.includes(f.anchor)) {
        fe.anchor = "That heading isn't in the post any more. Choose another place.";
      }
      if (fe.name || fe.anchor) featuredErrors[f.key] = fe;
    }
  }

  // Call to action.
  const ctaHeadline = form.ctaHeadline.trim();
  const ctaBody = form.ctaBody.trim();
  const linkErrors: Record<string, { label?: string; path?: string }> = {};
  if (ctaHeadline === "" && (ctaBody !== "" || form.ctaLinks.length > 0)) {
    e.ctaHeadline = "A call to action needs a headline (or remove its text and links).";
  } else {
    e.ctaHeadline = over(ctaHeadline, BLOG_LIMITS.ctaHeadline);
  }
  e.ctaBody = over(ctaBody, BLOG_LIMITS.ctaBody);
  if (form.ctaLinks.length > BLOG_LIMITS.ctaLinks) e.ctaLinks = `At most ${BLOG_LIMITS.ctaLinks} links.`;
  for (const l of form.ctaLinks) {
    const le: { label?: string; path?: string } = {};
    const label = l.label.trim();
    if (label === "") le.label = "Give the link a label.";
    else le.label = over(label, BLOG_LIMITS.linkLabel);
    if (l.dest === "path") {
      const path = l.path.trim();
      if (charLen(path) > BLOG_LIMITS.linkPath) le.path = over(path, BLOG_LIMITS.linkPath);
      else if (linkTo(l) === null) le.path = "Use a path on this site that starts with /, e.g. /cards or /atlas.";
    }
    if (le.label || le.path) linkErrors[l.key] = le;
  }

  const errors: BlogFormErrors = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
  if (Object.keys(blockErrors).length > 0) errors.blocks = blockErrors;
  if (Object.keys(featuredErrors).length > 0) errors.featured = featuredErrors;
  if (Object.keys(linkErrors).length > 0) errors.links = linkErrors;

  const count = countErrors(errors);
  if (count > 0) return { ok: false, errors, count };

  return {
    ok: true,
    payload: {
      slug,
      number,
      title,
      eyebrow,
      tone: form.tone,
      summary,
      kind: form.kind,
      blocks: article ? draftBlocks(form.blocks) : [],
      cta: draftCta(form),
      featured_cards: article ? draftFeatured(form.featured) : [],
      cover_asset_id: form.coverAssetId,
    },
  };
}

/**
 * Copy for the table's unique-constraint errors (slug, number), or null for
 * anything else (adminDb.friendlyDbError handles the rest).
 */
export function blogConflictMessage(err: { code?: string; message?: string; details?: string | null } | null | undefined): string | null {
  if (err?.code !== "23505") return null;
  const all = `${err.message ?? ""} ${err.details ?? ""}`;
  if (/slug/i.test(all)) return "Another post already uses this slug.";
  if (/number/i.test(all)) return "Another post already uses this entry number.";
  return null;
}

/** Assets the saved post used that the new version no longer does (to tidy up after saving). */
export function droppedAssets(before: readonly string[], after: readonly string[]): string[] {
  return before.filter((id) => !after.includes(id));
}
