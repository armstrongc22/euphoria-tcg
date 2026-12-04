/**
 * Privileged publishing operations. Every route re-checks is_admin() in
 * Postgres with the caller's own JWT, so the SQL-only admin grant and the
 * unlock of this sign-in session (PIN + emailed code, routes/adminUnlock.ts)
 * are enforced on every request — never by the UI.
 *
 * Chapter metadata, page order, scheduling etc. go straight from the dashboard
 * to Postgres under RLS (admin policies). Only what needs a server secret or
 * the R2 binding lives here: uploads, deletes, and signed preview URLs.
 */
import type { RequestContext } from "../app";
import type { AuthUser } from "../auth";
import { checkCatalog, type CatalogReport } from "../billing/catalog";
import type { MediaAssetRow } from "../db";
import { DbError } from "../db";
import { HttpError, badRequest, forbidden, isUuid, json, notConfigured, readJson } from "../http";
import { extensionFor, mediaCacheKey, sniffMatches } from "../media";

const MAX_BYTES: Record<MediaAssetRow["kind"], number> = {
  cover: 15 * 1024 * 1024,
  page: 25 * 1024 * 1024,
  artwork: 25 * 1024 * 1024,
  blog: 15 * 1024 * 1024,
};

const isAssetKind = (v: string | null): v is MediaAssetRow["kind"] => v !== null && Object.hasOwn(MAX_BYTES, v);

async function requireAdmin(ctx: RequestContext): Promise<AuthUser> {
  const user = await ctx.requireUser();
  // Each check is a database call; bulk page uploads stay far below this.
  ctx.rateLimit("admin", 600, 60_000, user.id);
  if (!(await ctx.repo().isAdmin(user.token))) {
    throw forbidden("admin_required", "Administrator access is required: unlock the dashboard with your PIN and the emailed code.");
  }
  return user;
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let catalogCache: { at: number; key: string; value: CatalogReport } | null = null;
const CATALOG_TTL_MS = 5 * 60 * 1000;
export function clearCatalogCache(): void {
  catalogCache = null;
}

/**
 * GET /api/admin/billing-check: the read-only Stripe catalogue check (prices,
 * product, tax code, and whether the advertised labels match the real prices).
 * ?fresh=1 skips the 5-minute cache, e.g. right after editing a label.
 */
export async function billingCheck(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const billing = ctx.deps.billing;
  const cfg = ctx.cfg.stripe;
  if (!billing || !cfg) throw notConfigured(`Billing (${ctx.cfg.stripeProblem ?? "Stripe"})`);
  const repo = ctx.repo();
  const labels = {
    monthly: await repo.getSetting<string>("premium_price_label"),
    yearly: await repo.getSetting<string>("premium_price_label_yearly"),
  };
  const key = JSON.stringify([cfg.priceId, cfg.yearlyPriceId, labels]);
  const now = ctx.nowMs();
  const fresh = ctx.url.searchParams.get("fresh") === "1";
  if (fresh || !catalogCache || catalogCache.key !== key || now - catalogCache.at > CATALOG_TTL_MS) {
    catalogCache = { at: now, key, value: await checkCatalog(cfg, billing, labels) };
  }
  return json(catalogCache.value);
}

export async function status(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  const isAdmin = await ctx.repo().isAdmin(user.token);
  // adminCodes: whether this Worker can email unlock codes at all.
  return json({ isAdmin, adminCodes: ctx.deps.mailer !== null && ctx.cfg.adminCodeEmail !== null });
}

/**
 * PUT /api/admin/assets?kind=page&filename=001.webp&width=1600&height=2400
 * kind: cover | page | artwork | blog. Body: the raw image bytes. Content-Type must be the image type.
 */
export async function uploadAsset(ctx: RequestContext): Promise<Response> {
  const user = await requireAdmin(ctx);
  const store = ctx.deps.store;
  if (!store) throw notConfigured("Media storage");
  ctx.rateLimit("admin-upload", 600, 10 * 60 * 1000, user.id);

  const q = ctx.url.searchParams;
  const kind = q.get("kind");
  if (!isAssetKind(kind)) throw badRequest("invalid_kind");
  const contentType = (ctx.request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = extensionFor(contentType);
  if (!ext) throw badRequest("unsupported_type", "Upload WebP, JPEG, PNG or AVIF images.");
  const declared = Number(ctx.request.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES[kind]) throw new HttpError(413, "file_too_large");

  const body = await ctx.request.arrayBuffer();
  if (body.byteLength === 0) throw badRequest("empty_file");
  if (body.byteLength > MAX_BYTES[kind]) throw new HttpError(413, "file_too_large");
  if (!sniffMatches(contentType, new Uint8Array(body, 0, Math.min(body.byteLength, 16)))) {
    throw badRequest("type_mismatch", "The file contents don't match its image type.");
  }

  const dim = (v: string | null) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 20000 ? n : null;
  };
  const filename = (q.get("filename") ?? "").slice(0, 255) || null;
  const sha256 = hex(await crypto.subtle.digest("SHA-256", body));
  const id = crypto.randomUUID();
  const key = `${kind}/${id}.${ext}`;

  await store.put(key, body, contentType, { sha256, ...(filename ? { filename } : {}) });
  try {
    const row = await ctx.repo().insertMediaAsset({
      id,
      kind,
      r2_key: key,
      content_type: contentType,
      bytes: body.byteLength,
      width: dim(q.get("width")),
      height: dim(q.get("height")),
      sha256,
      original_filename: filename,
      created_by: user.id,
    });
    return json({ asset: row }, 201);
  } catch (e) {
    await store.delete(key).catch(() => undefined); // never leave an orphan object
    throw e;
  }
}

export async function deleteAsset(ctx: RequestContext, params: Record<string, string>): Promise<Response> {
  await requireAdmin(ctx);
  const store = ctx.deps.store;
  if (!store) throw notConfigured("Media storage");
  const id = params["assetId"] ?? "";
  if (!isUuid(id)) throw badRequest("invalid_id");
  const repo = ctx.repo();
  const asset = await repo.getMediaAsset(id);
  if (!asset) return json({ deleted: false }, 404);
  try {
    await repo.deleteMediaAsset(id);
  } catch (e) {
    if (e instanceof DbError && e.code === "23503") {
      throw new HttpError(409, "asset_in_use", "This image is still used by a chapter page. Remove the page first.");
    }
    throw e;
  }
  await store.delete(asset.r2_key);
  // Drop this data centre's edge copy now. Elsewhere a copy is reachable only
  // through a signature issued before the delete (minutes) or a cover's 60 s
  // visibility verdict, and both run out on their own.
  const cache = ctx.deps.cache;
  if (cache?.delete) ctx.waitUntil(cache.delete(mediaCacheKey(ctx.request.url, asset.r2_key)).catch(() => false));
  return json({ deleted: true });
}

/** Signed URLs for admin previews/thumbnails (any asset, including unpublished). */
export async function mediaUrls(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const signer = ctx.deps.signer;
  if (!signer) throw notConfigured("Media signing");
  const body = await readJson<{ assetIds?: unknown }>(ctx.request, 64_000);
  const ids = Array.isArray(body.assetIds) ? body.assetIds.filter(isUuid).slice(0, 300) : [];
  const assets = await ctx.repo().getMediaAssets(ids);
  const now = ctx.nowMs();
  const urls: Record<string, string> = {};
  for (const a of assets) urls[a.id] = (await signer.signedUrl(a.r2_key, now, ctx.cfg.mediaUrlTtlSeconds)).url;
  return json({ urls });
}
