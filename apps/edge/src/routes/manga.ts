/**
 * Reader manifest + media delivery — where premium access is ENFORCED.
 *
 * The manifest is the only way to obtain page URLs. For each page it decides,
 * server-side, whether this caller may see it:
 *   - unreleased (draft / scheduled / archived) chapters → 404, except an admin
 *     preview (`?preview=1` with an admin session);
 *   - free chapters, or premium chapters past their `free_from` date → all pages;
 *   - premium chapters → the first `preview_pages` pages for everyone, the rest
 *     only when has_premium_access() is true for this user + Stripe mode.
 * Locked pages are returned WITHOUT any URL. Unlocked pages get an HMAC-signed
 * URL that expires (MEDIA_URL_TTL_SECONDS, bucketed for browser caching).
 */
import { entitlementLivemode } from "../config";
import type { RequestContext } from "../app";
import type { ChapterRow, ManifestSource } from "../db";
import { forbidden, isUuid, json, notConfigured, notFound } from "../http";
import { MEDIA_KEY_RE, publicMediaUrl, serveObject } from "../media";

export interface ManifestPage {
  position: number;
  width: number | null;
  height: number | null;
  isSpread: boolean;
  alt: string | null;
  url: string | null;
  locked: boolean;
}

export type AccessReason = "free" | "free_window" | "subscriber" | "preview" | "admin_preview" | "signed_out" | "not_subscribed";

export function isReleased(ch: Pick<ChapterRow, "status" | "publish_at">, nowMs: number): boolean {
  return ch.status === "published" && ch.publish_at !== null && Date.parse(ch.publish_at) <= nowMs;
}

export function isFreeNow(ch: Pick<ChapterRow, "access_level" | "free_from">, nowMs: number): boolean {
  return ch.access_level === "free" || (ch.free_from !== null && Date.parse(ch.free_from) <= nowMs);
}

export async function manifest(ctx: RequestContext, params: Record<string, string>): Promise<Response> {
  const slug = params["slug"] ?? "";
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 120) throw notFound();
  ctx.rateLimit("manifest", 120, 60 * 1000);
  const signer = ctx.deps.signer;
  if (!signer) throw notConfigured("Media signing");
  const repo = ctx.repo();
  const now = ctx.nowMs();

  const src: ManifestSource | null = await repo.getManifestSource(slug);
  if (!src) throw notFound();
  const ch = src.chapter;
  const user = await ctx.user();

  const wantsPreview = ctx.url.searchParams.get("preview") === "1";
  const adminPreview = wantsPreview && user !== null && (await repo.isAdmin(user.token));
  if (!isReleased(ch, now) && !adminPreview) throw notFound();

  const free = isFreeNow(ch, now);
  const livemode = entitlementLivemode(ctx.cfg);
  const entitled =
    free || adminPreview
      ? true
      : user !== null && !user.isAnonymous
        ? await repo.hasPremiumAccess(user.id, livemode, ctx.cfg.pastDueGraceDays)
        : false;

  const reason: AccessReason = adminPreview
    ? "admin_preview"
    : ch.access_level === "free"
      ? "free"
      : free
        ? "free_window"
        : entitled
          ? "subscriber"
          : user === null
            ? "signed_out"
            : "not_subscribed";

  let earliestExpiry: number | null = null;
  const pages: ManifestPage[] = [];
  for (const p of src.pages) {
    const unlocked = entitled || p.position <= ch.preview_pages;
    let url: string | null = null;
    if (unlocked) {
      const signed = await signer.signedUrl(p.r2_key, now, ctx.cfg.mediaUrlTtlSeconds);
      url = signed.url;
      earliestExpiry = earliestExpiry === null ? signed.exp : Math.min(earliestExpiry, signed.exp);
    }
    pages.push({
      position: p.position,
      width: p.width,
      height: p.height,
      isSpread: p.is_spread,
      // A locked page's alt text can describe the page: send it only with the image.
      alt: unlocked ? p.alt_text : null,
      url,
      locked: !unlocked,
    });
  }

  const premiumEnabled = (await repo.getSetting<boolean>("premium_enabled")) === true;
  const series = src.series;
  return json({
    chapter: {
      id: ch.id,
      slug: ch.slug,
      number: Number(ch.number),
      title: ch.title,
      summary: ch.summary,
      synopsis: ch.synopsis,
      coverUrl: publicMediaUrl(ch.cover_asset_id),
      publishAt: ch.publish_at,
      status: ch.status,
      accessLevel: ch.access_level,
      freeFrom: ch.free_from,
      mature: ch.mature,
      contentWarning: ch.content_warning,
      readingDirection: ch.reading_direction ?? series?.default_reading_direction ?? "rtl",
      viewMode: ch.view_mode ?? series?.default_view_mode ?? "paged",
      amazonUrl: ch.amazon_url,
      pageCount: src.pages.length,
    },
    series: series ? { slug: series.slug, title: series.title } : null,
    access: {
      entitled,
      reason,
      previewPages: entitled ? src.pages.length : Math.min(ch.preview_pages, src.pages.length),
      lockedPages: pages.filter((p) => p.locked).length,
      premiumEnabled,
    },
    pages,
    prev: src.prev ? { ...src.prev, number: Number(src.prev.number) } : null,
    next: src.next ? { ...src.next, number: Number(src.next.number) } : null,
    expiresAt: earliestExpiry === null ? null : new Date(earliestExpiry * 1000).toISOString(),
  });
}

export async function signedMedia(ctx: RequestContext, params: Record<string, string>): Promise<Response> {
  const key = params["key"] ?? "";
  const { signer, store } = ctx.deps;
  if (!signer) throw notConfigured("Media signing");
  if (!store) throw notConfigured("Media storage");
  const exp = Number(ctx.url.searchParams.get("e"));
  const sig = ctx.url.searchParams.get("s") ?? "";
  if (!MEDIA_KEY_RE.test(key) || !(await signer.verify(key, exp, sig, ctx.nowMs()))) {
    throw forbidden("invalid_or_expired_link", "This image link is invalid or has expired. Reload the chapter.");
  }
  const secondsLeft = exp - Math.floor(ctx.nowMs() / 1000);
  return serveObject(ctx.request, store, key, "private", ctx.deps.cache, ctx.waitUntil, secondsLeft);
}

/**
 * Visibility verdicts for public assets, cached per isolate for 60s so a
 * catalogue full of covers doesn't cost one database call per image. A cover
 * that becomes public (release) or private (unpublish) converges within 60s.
 */
const PUBLIC_VERDICT_TTL_MS = 60_000;
const publicVerdicts = new Map<string, { at: number; value: { r2_key: string; content_type: string } | null }>();

export function clearPublicVerdictCache(): void {
  publicVerdicts.clear();
}

export async function publicMedia(ctx: RequestContext, params: Record<string, string>): Promise<Response> {
  const assetId = params["assetId"] ?? "";
  if (!isUuid(assetId)) throw notFound();
  const { store } = ctx.deps;
  if (!store) throw notConfigured("Media storage");
  const now = ctx.nowMs();
  let cached = publicVerdicts.get(assetId);
  if (!cached || now - cached.at > PUBLIC_VERDICT_TTL_MS) {
    // Only uncached lookups count (random ids each cost a database call), so a
    // reader browsing covers never notices.
    ctx.rateLimit("media-public-lookup", 120, 60_000);
    if (publicVerdicts.size > 5_000) publicVerdicts.clear();
    cached = { at: now, value: await ctx.repo().mediaPublicAsset(assetId) };
    publicVerdicts.set(assetId, cached);
  }
  const asset = cached.value;
  // Defence in depth: page images are only ever served through signed URLs.
  if (!asset || !MEDIA_KEY_RE.test(asset.r2_key) || asset.r2_key.startsWith("page/")) throw notFound();
  return serveObject(ctx.request, store, asset.r2_key, "public", ctx.deps.cache, ctx.waitUntil);
}
