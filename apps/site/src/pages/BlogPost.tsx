import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Link, useParams, useRevalidator } from "react-router-dom";
import type { BlogPost as Post } from "../blog/posts";
import { BlogCta, BlogDispatch } from "../blog/BlogCta";
import { LoreCardAside } from "../blog/LoreCardAside";
import { resolveFeaturedCards } from "../blog/featured";
import { useBlogPostData } from "../blog/blogData";
import { blogImageUrl } from "../blog/blogLogic";
import { CardDetailModal } from "../cards/CardDetailModal";
import type { Card } from "../cards/types";
import { usePageTitle } from "../usePageTitle";
import { BETA_URL } from "../beta";
import "./blog.css";

/** "Entry 03": the docket number, two digits. */
export const entryNo = (post: Post): string => String(post.number).padStart(2, "0");

/** Whole minutes at an unhurried 230 words a minute (never less than one). Images aren't counted. */
export function readingMinutes(post: Post): number {
  const words = (post.blocks ?? []).reduce(
    (n, b) => (b.kind === "img" ? n : n + b.text.split(/\s+/).filter(Boolean).length),
    0,
  );
  return Math.max(1, Math.ceil(words / 230));
}

/** "Faction File · Dwarf" → { kind: "Faction File", subject: "Dwarf" }. */
export function eyebrowParts(post: Post): { kind: string; subject: string | undefined } {
  const [kind = post.eyebrow, ...rest] = post.eyebrow.split(" · ");
  return { kind, subject: rest.length > 0 ? rest.join(" · ") : undefined };
}

/**
 * Graffiti faction emblems shown as the banner/hero of each faction file
 * (public/images/factions, optimized webp, 900×507 with true alpha). Keyed by
 * slug so the restricted Shamans entry can never pick one up: its
 * corrupted-archive treatment IS its identity. "sonics" is pre-wired for when
 * that archive entry lands.
 */
export const FACTION_BANNERS: Record<string, { src: string; alt: string }> = {
  dwarves: { src: "images/factions/dwarf_faction.webp", alt: "Dwarf faction emblem" },
  monks: { src: "images/factions/monk_faction.webp", alt: "Monk faction emblem" },
  surfers: { src: "images/factions/surfer_faction.webp", alt: "Surfer faction emblem" },
  sonics: { src: "images/factions/sonic_faction.webp", alt: "Sonic faction emblem" },
};

/**
 * The archive couldn't be read (manga platform builds, in the browser): say so
 * plainly, with a way to try again. Shared with /blog.
 */
export function ArchiveUnreachable() {
  const revalidator = useRevalidator();
  const busy = revalidator.state === "loading";
  return (
    <div className="bl-unreachable" role="alert">
      <p className="bw-lede">The archive couldn't be reached just now.</p>
      <button type="button" className="eu-btn eu-btn--ghost" disabled={busy} onClick={() => void revalidator.revalidate()}>
        {busy ? "Trying again…" : "Try again"}
      </button>
    </div>
  );
}

/** Where a post's images come from: the public media route, or (the dashboard's preview) signed admin URLs. */
export type ImageUrlFor = (assetId: string) => string | undefined;

const publicImage: ImageUrlFor = (assetId) => blogImageUrl(assetId);

/**
 * Single blog post page (/blog/:slug). Articles render as a long-form reading
 * page filed like an official record; the Shaman entry renders as a
 * restricted/corrupted archive file, deliberately with NO lore body: the
 * withheld information is the worldbuilding (see
 * /content/blog-source-documents/README.md).
 */
export function BlogPost() {
  const { slug } = useParams<{ slug: string }>();
  const { post, prev, next, state } = useBlogPostData(slug);
  usePageTitle(post !== undefined ? post.title : state === "ready" ? "Post not found" : "Blog");

  if (post === undefined) {
    if (state === "pending") {
      return (
        <div className="bl bl-missing">
          <p className="bw-eyebrow">Euphorian Archive</p>
          <p className="bw-meta" role="status">
            Opening the archive…
          </p>
        </div>
      );
    }
    if (state === "unavailable") {
      return (
        <div className="bl bl-missing">
          <p className="bw-eyebrow">Euphorian Archive</p>
          <ArchiveUnreachable />
          <Link className="eu-btn eu-btn--ghost" to="/blog">
            ← Back to the blog
          </Link>
        </div>
      );
    }
    return (
      <div className="bl bl-missing">
        <p className="bw-eyebrow">Euphorian Archive</p>
        <h1 className="bw-title">Post not found</h1>
        <p className="bw-lede">No entry lives at this address.</p>
        <Link className="eu-btn eu-btn--ghost" to="/blog">
          ← Back to the blog
        </Link>
      </div>
    );
  }

  if (post.kind === "restricted") return <RestrictedArchive post={post} prev={prev} next={next} />;

  return <ArticlePost post={post} prev={prev} next={next} />;
}

export interface PostViewProps {
  readonly post: Post;
  /** The docket neighbours (prev/next navigation); none in the dashboard's preview. */
  readonly prev?: Post | undefined;
  readonly next?: Post | undefined;
  /** URLs for the cover and body images (default: the public media route). */
  readonly imageUrl?: ImageUrlFor;
  /** The dashboard's preview: the page as published, without the Dispatch signup. */
  readonly preview?: boolean;
}

/**
 * Normal article layout: a record header (the faction emblem on faction files,
 * or the post's cover, with the filing details beneath the title), then the
 * text at a reading measure. Featured cards render as editorial callouts woven
 * into the body: anchored cards follow their h2, unanchored ones follow the
 * lead paragraph. One shared detail modal serves every callout. Exported for
 * the publishing dashboard's preview.
 */
export function ArticlePost({ post, prev, next, imageUrl = publicImage, preview = false }: PostViewProps) {
  const [selected, setSelected] = useState<Card | null>(null);
  const featured = resolveFeaturedCards(post.featuredCards ?? []);
  const leadCards = featured.filter((f) => f.anchor === undefined);
  const cardsAfterHeading = (heading: string) => featured.filter((f) => f.anchor === heading);

  let firstParagraphSeen = false;
  const banner = FACTION_BANNERS[post.slug];
  const cover = banner === undefined && post.coverAssetId ? imageUrl(post.coverAssetId) : undefined;
  const { kind, subject } = eyebrowParts(post);
  const figures = post.featuredCards?.length ?? 0;

  return (
    <article
      className={`bl-post bl-tone--${post.tone}${banner !== undefined || cover !== undefined ? " bl-post--emblem" : ""}`}
    >
      <Link to="/blog" className="bl-back">
        The archive
      </Link>

      <header className="bl-post__head">
        <div className="bl-post__heading">
          <p className="bw-eyebrow">Euphorian Archive · Entry {entryNo(post)}</p>
          <h1 className="bw-display bl-post__title">{post.title}</h1>
          <p className="bw-lede bl-post__dek">{post.summary}</p>
        </div>
        {banner !== undefined && (
          <figure className="bl-emblem">
            <img
              src={`${import.meta.env.BASE_URL}${banner.src}`}
              alt={banner.alt}
              width={900}
              height={507}
              decoding="async"
            />
          </figure>
        )}
        {cover !== undefined && (
          <figure className="bl-emblem bl-emblem--cover">
            <img src={cover} alt="" decoding="async" />
          </figure>
        )}
        <dl className="bl-record">
          <div>
            <dt>Filed under</dt>
            <dd>{kind}</dd>
          </div>
          {subject !== undefined && (
            <div>
              <dt>Subject</dt>
              <dd>{subject}</dd>
            </div>
          )}
          <div>
            <dt>Reading time</dt>
            <dd>{readingMinutes(post)} min</dd>
          </div>
          {figures > 0 && (
            <div>
              <dt>Known figures</dt>
              <dd>{figures}</dd>
            </div>
          )}
        </dl>
      </header>

      <div className="bl-post__body">
        {(post.blocks ?? []).flatMap((block, i) => {
          switch (block.kind) {
            case "h2":
              return [
                <h2 key={i} className="bl-post__h2">
                  {block.text}
                </h2>,
                ...cardsAfterHeading(block.text).map((f) => (
                  <LoreCardAside key={`card-${f.card.id}`} card={f.card} onSelect={setSelected} />
                )),
              ];
            case "pull":
              return [
                <p key={i} className="bl-post__pull">
                  {block.text}
                </p>,
              ];
            case "img": {
              const src = imageUrl(block.asset);
              return [
                <figure key={i} className="bl-figure">
                  {src !== undefined ? (
                    <img src={src} alt={block.alt} loading="lazy" decoding="async" />
                  ) : (
                    <span className="bl-figure__missing" role="img" aria-label={block.alt} />
                  )}
                  {block.caption !== undefined && block.caption !== "" && (
                    <figcaption className="bl-figure__caption">{block.caption}</figcaption>
                  )}
                </figure>,
              ];
            }
            default: {
              if (firstParagraphSeen) return [<p key={i}>{block.text}</p>];
              firstParagraphSeen = true;
              return [
                <p key={i} className="bl-post__first">
                  {block.text}
                </p>,
                ...leadCards.map((f) => (
                  <LoreCardAside key={`card-${f.card.id}`} card={f.card} onSelect={setSelected} />
                )),
              ];
            }
          }
        })}
      </div>
      <p className="bl-post__end">End of entry {entryNo(post)}</p>

      {post.cta !== undefined && <BlogCta cta={post.cta} tone={post.tone} />}
      {!preview && <BlogDispatch />}

      {selected !== null && <CardDetailModal card={selected} onClose={() => setSelected(null)} />}
      <footer className="bl-post__foot">
        <DocketNav prev={prev} next={next} />
        <Link className="bw-more bl-post__all" to="/blog">
          All entries
        </Link>
      </footer>
    </article>
  );
}

/** Prev/next pagination between docket entries, shown on every post page. */
function DocketNav({ prev, next }: { readonly prev: Post | undefined; readonly next: Post | undefined }) {
  if (prev === undefined && next === undefined) return null;
  return (
    <nav className="bl-docket" aria-label="Blog entries">
      {prev !== undefined ? (
        <Link to={`/blog/${prev.slug}`} className="bl-docket__link bl-docket__link--prev">
          <span className="bl-docket__dir">← Entry {entryNo(prev)}</span>
          <span className="bl-docket__title">{prev.title}</span>
        </Link>
      ) : (
        <span />
      )}
      {next !== undefined ? (
        <Link to={`/blog/${next.slug}`} className="bl-docket__link bl-docket__link--next">
          <span className="bl-docket__dir">Entry {entryNo(next)} →</span>
          <span className="bl-docket__title">{next.title}</span>
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

/**
 * The stage is full-bleed. 100vw would include a classic scrollbar and scroll
 * the page sideways, so the stage is sized to the root's client width instead
 * (kept current as the scrollbar comes and goes); 100vw is only the fallback.
 */
function useClientWidthVar(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const root = document.documentElement;
    const set = () => el.style.setProperty("--bl-vw", `${root.clientWidth}px`);
    set();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    observer?.observe(root);
    window.addEventListener("resize", set);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", set);
    };
  }, [ref]);
}

/**
 * The Shaman special case: a full-bleed corrupted-archive page. Static TV
 * fuzz + scanlines + a violet distortion bloom, a distressed RESTRICTED
 * ARCHIVE stamp, and a terse intelligence-style notice. Polished and
 * intentional: never a normal faction primer, never a marketing block.
 * Exported for the publishing dashboard's preview.
 */
export function RestrictedArchive({ post, prev, next }: PostViewProps) {
  const stage = useRef<HTMLDivElement>(null);
  useClientWidthVar(stage);
  return (
    <div className="eu-restricted bl-restricted" data-slug={post.slug} ref={stage}>
      <div className="eu-restricted__static" aria-hidden="true" />
      <div className="eu-restricted__scanlines" aria-hidden="true" />

      <div className="eu-restricted__readout eu-restricted__readout--tl" aria-hidden="true">
        <span>ARCHIVE STATUS: COMPROMISED</span>
        <span>CLASSIFICATION: EXTREME RISK</span>
      </div>
      <div className="eu-restricted__readout eu-restricted__readout--br" aria-hidden="true">
        <span>SIGNAL LOST</span>
        <span>FILE CORRUPTED</span>
      </div>

      <div className="eu-restricted__center">
        <h1 className="eu-restricted__file">
          <span className="bw-sr">{post.title}: </span>
          EUPHORIAN ARCHIVE · ENTRY {entryNo(post)} · SUBJECT: SHAMAN
        </h1>

        <div className="eu-restricted__stamp" role="img" aria-label="Restricted archive">
          RESTRICTED
          <br />
          ARCHIVE
        </div>

        <p className="eu-restricted__denied" aria-hidden="true">
          ACCESS DENIED
        </p>

        <div className="eu-restricted__notice">
          <p>The contents of this page have been restricted, erased, or otherwise rendered inaccessible.</p>
          <p>What can be responsibly shared is that Shamans are as old as Euphoria itself.</p>
          <p>And the one truth that has followed them throughout history is this:</p>
        </div>

        <p className="eu-restricted__warning">IF YOU ARE FACE TO FACE WITH A SHAMAN, RUN.</p>

        {post.cta !== undefined && (
          <div className="eu-restricted__cta">
            <p className="eu-restricted__cta-head">{post.cta.headline}</p>
            <div className="eu-restricted__cta-links">
              {post.cta.links.map((link) =>
                link.to === "beta" ? (
                  <a key={link.label} href={BETA_URL} className="eu-restricted__exit">
                    {link.label.toUpperCase()}
                  </a>
                ) : (
                  <Link key={link.label} to={link.to} className="eu-restricted__exit">
                    {link.label.toUpperCase()}
                  </Link>
                ),
              )}
            </div>
          </div>
        )}

        <nav className="eu-restricted__nav" aria-label="Blog entries">
          {prev !== undefined && (
            <Link to={`/blog/${prev.slug}`} className="eu-restricted__exit">
              ← ENTRY {entryNo(prev)}
            </Link>
          )}
          {next !== undefined && (
            <Link to={`/blog/${next.slug}`} className="eu-restricted__exit">
              ENTRY {entryNo(next)} →
            </Link>
          )}
        </nav>
      </div>
    </div>
  );
}
