import { Link } from "react-router-dom";
import { cardThumbUrl } from "@euphoria/core/cards";
import type { BlogPost as Post } from "../blog/posts";
import { BlogDispatch } from "../blog/BlogCta";
import { resolveFeaturedCards } from "../blog/featured";
import { useBlogIndexData, type BlogLoadState } from "../blog/blogData";
import { blogImageUrl, leadPost } from "../blog/blogLogic";
import { usePageTitle } from "../usePageTitle";
import { ArchiveUnreachable, FACTION_BANNERS, entryNo, readingMinutes } from "./BlogPost";
import "./blog.css";

const BASE = import.meta.env.BASE_URL;

/** "4 min read · 4 known figures" (an article's; the restricted file has none). */
function metaLine(post: Post): string {
  const figures = post.featuredCards?.length ?? 0;
  return [`${readingMinutes(post)} min read`, figures > 0 ? `${figures} known figures` : null]
    .filter(Boolean)
    .join(" · ");
}

/**
 * /blog: the Euphorian Archive, laid out like a chronicle's contents page.
 * The newest entry leads, then every entry in docket order as a ruled line
 * (number, filing mark, title, dek), with a card from the entry where it has
 * one. The restricted Shaman file keeps its classified mark. The Dispatch
 * signup closes the page.
 *
 * The entries are posts.ts, or with the manga platform built in, the published
 * posts from the database (blog/blogData.ts).
 */
export function Blog() {
  usePageTitle("Blog");
  const { posts, state } = useBlogIndexData();
  const lead = leadPost(posts);
  return (
    <div className="bl">
      <header className="bl-mast">
        <div>
          <p className="bw-eyebrow">Blog · Updates &amp; lore</p>
          <h1 className="bw-display">The Euphorian Archive</h1>
        </div>
        <p className="bw-lede bl-mast__lede">
          Dispatches from the world of Euphoria — faction files, location files, and letters from the founder.
        </p>
      </header>

      {/* Two slots, as before the archive could be pending, so the page's markup (and its ids) stay the same. */}
      {state !== "ready" ? <ArchiveStatus state={state} /> : lead !== undefined && <LeadEntry post={lead} />}

      {state === "ready" && (
        <section className="bl-archive" aria-labelledby="bl-archive-title">
          <div className="bl-archive__head">
            <h2 className="bw-heading" id="bl-archive-title">
              Every entry
            </h2>
            <p className="bw-meta">{posts.length} entries, in the order they were filed</p>
          </div>
          <ol className="bl-index">
            {posts.map((post) => (
              <li key={post.slug}>
                <ArchiveRow post={post} />
              </li>
            ))}
          </ol>
        </section>
      )}

      <BlogDispatch />
    </div>
  );
}

/**
 * The archive while its entries aren't known: still being read (a prerendered
 * page whose build couldn't read them), or unreachable just now.
 */
function ArchiveStatus({ state }: { readonly state: Exclude<BlogLoadState, "ready"> }) {
  return (
    <section className="bl-archive bl-archive--status" aria-labelledby="bl-archive-title">
      <div className="bl-archive__head">
        <h2 className="bw-heading" id="bl-archive-title">
          Every entry
        </h2>
      </div>
      {state === "pending" ? (
        <p className="bw-meta" role="status">
          Opening the archive…
        </p>
      ) : (
        <ArchiveUnreachable />
      )}
    </section>
  );
}

/** The newest entry, set large: its emblem or cover when it has one, else its number cut into a plate. */
function LeadEntry({ post }: { readonly post: Post }) {
  const banner = FACTION_BANNERS[post.slug];
  const cover = banner === undefined && post.coverAssetId ? blogImageUrl(post.coverAssetId) : undefined;
  return (
    <section className={`bl-lead bl-tone--${post.tone}`} aria-labelledby="bl-lead-title">
      <div className={`bl-plate${banner === undefined && cover === undefined ? " bl-plate--inscribed" : ""}`}>
        {banner !== undefined ? (
          <img src={`${BASE}${banner.src}`} alt={banner.alt} width={900} height={507} decoding="async" />
        ) : cover !== undefined ? (
          <img src={cover} alt="" decoding="async" />
        ) : (
          <div className="bl-plate__inscription" aria-hidden="true">
            <span className="bl-plate__word">Entry</span>
            <span className="bl-plate__num">{entryNo(post)}</span>
          </div>
        )}
      </div>
      <div className="bl-lead__text">
        <p className="bw-eyebrow">Latest entry · Entry {entryNo(post)}</p>
        <p className="bl-kind">{post.eyebrow}</p>
        <h2 className="bw-title bl-lead__title" id="bl-lead-title">
          {post.title}
        </h2>
        <p className="bw-lede">{post.summary}</p>
        <p className="bw-meta">{metaLine(post)}</p>
        <Link to={`/blog/${post.slug}`} className="eu-btn eu-btn--green">
          Read the entry<span className="bw-sr">: {post.title}</span>
        </Link>
      </div>
    </section>
  );
}

/** One line of the contents: number, filing mark, title, dek, and art where the entry has it. */
function ArchiveRow({ post }: { readonly post: Post }) {
  const restricted = post.kind === "restricted";
  const art = restricted ? undefined : resolveFeaturedCards(post.featuredCards ?? [])[0]?.card;
  return (
    <Link
      to={`/blog/${post.slug}`}
      className={`bl-row bl-tone--${post.tone}${restricted ? " bl-row--restricted" : ""}`}
    >
      <span className="bl-row__no" aria-hidden="true">
        {entryNo(post)}
      </span>
      <div className="bl-row__body">
        <p className="bl-kind">
          <span className="bw-sr">Entry {entryNo(post)} · </span>
          {post.eyebrow}
        </p>
        <h3 className="bl-row__title">
          {post.title}
          {restricted && <span className="bl-stamp">Restricted</span>}
        </h3>
        <p className="bl-row__dek">{post.summary}</p>
        {!restricted && <p className="bl-row__meta">{metaLine(post)}</p>}
      </div>
      {art !== undefined && (
        <img
          className="bl-row__art"
          src={cardThumbUrl(art, BASE)}
          alt=""
          width={420}
          height={630}
          loading="lazy"
          decoding="async"
        />
      )}
      <span className="bl-row__go" aria-hidden="true">
        →
      </span>
    </Link>
  );
}
