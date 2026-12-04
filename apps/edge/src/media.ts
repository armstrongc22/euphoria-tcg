/**
 * Manga media: storage port, HMAC-signed URLs, and the serving path.
 *
 * Page images are private. The manifest route issues short-lived signed URLs
 * only after deciding the reader may see that page; the media route verifies
 * the signature (no database round trip per image) and streams the object
 * from R2, using the edge cache keyed by OBJECT, never by signature — so every
 * entitled reader shares cache hits while unsigned requests are always refused.
 */

export interface StoredObject {
  body: ReadableStream | ArrayBuffer | string;
  contentType: string;
  size: number;
  etag: string;
}

export interface MediaStore {
  get(key: string): Promise<StoredObject | null>;
  put(key: string, body: ArrayBuffer, contentType: string, meta: Record<string, string>): Promise<void>;
  delete(key: string): Promise<void>;
}

export class R2MediaStore implements MediaStore {
  constructor(private readonly bucket: R2Bucket) {}

  async get(key: string): Promise<StoredObject | null> {
    const obj = await this.bucket.get(key);
    if (obj === null) return null;
    return {
      body: obj.body as unknown as ReadableStream,
      contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
      size: obj.size,
      etag: obj.httpEtag,
    };
  }

  async put(key: string, body: ArrayBuffer, contentType: string, meta: Record<string, string>): Promise<void> {
    await this.bucket.put(key, body, { httpMetadata: { contentType }, customMetadata: meta });
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}

export const MEDIA_KEY_RE = /^(cover|page|artwork|blog)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg|png|avif)$/;

const EXTENSIONS: Record<string, string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/avif": "avif",
};

export function extensionFor(contentType: string): string | null {
  return EXTENSIONS[contentType] ?? null;
}

/** Checks the file's magic bytes really match its declared image type. */
export function sniffMatches(contentType: string, bytes: Uint8Array): boolean {
  const at = (i: number) => bytes[i] ?? -1;
  const ascii = (start: number, s: string) => [...s].every((ch, i) => at(start + i) === ch.charCodeAt(0));
  switch (contentType) {
    case "image/jpeg":
      return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
    case "image/png":
      return at(0) === 0x89 && ascii(1, "PNG");
    case "image/webp":
      return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/avif":
      return ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis"));
    default:
      return false;
  }
}

function b64url(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Expiries are rounded up to 5-minute buckets so repeat visits reuse URLs (browser cache hits). */
const EXPIRY_BUCKET_SECONDS = 300;

export class MediaSigner {
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(private readonly secret: string) {}

  private key(): Promise<CryptoKey> {
    this.keyPromise ??= crypto.subtle.importKey(
      "raw", new TextEncoder().encode(this.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    return this.keyPromise;
  }

  private static payload(key: string, exp: number): Uint8Array {
    return new TextEncoder().encode(`${key}\n${exp}`);
  }

  async sign(key: string, exp: number): Promise<string> {
    return b64url(await crypto.subtle.sign("HMAC", await this.key(), MediaSigner.payload(key, exp)));
  }

  /** Constant-time verification (WebCrypto HMAC verify) plus expiry check. */
  async verify(key: string, exp: number, sig: string, nowMs: number): Promise<boolean> {
    if (!Number.isSafeInteger(exp) || exp * 1000 < nowMs) return false;
    const raw = fromB64url(sig);
    if (raw === null || raw.length !== 32) return false;
    return crypto.subtle.verify("HMAC", await this.key(), raw, MediaSigner.payload(key, exp));
  }

  async signedUrl(key: string, nowMs: number, ttlSeconds: number): Promise<{ url: string; exp: number }> {
    const exp = Math.ceil((nowMs / 1000 + ttlSeconds) / EXPIRY_BUCKET_SECONDS) * EXPIRY_BUCKET_SECONDS;
    const sig = await this.sign(key, exp);
    return { url: `/media/s/${key}?e=${exp}&s=${sig}`, exp };
  }
}

export function publicMediaUrl(assetId: string | null): string | null {
  return assetId ? `/media/p/${assetId}` : null;
}

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete?(request: Request): Promise<boolean>;
}

/** The edge-cache key for an object (the same for public and signed reads). */
export function mediaCacheKey(baseUrl: string, key: string): Request {
  return new Request(new URL(`/__media-cache/${key}`, baseUrl).toString());
}

/**
 * Streams an object with safe headers. `scope` decides caching + embedding:
 *  - private: signed pages — browser-cacheable only, same-origin embedding only,
 *    and never for longer than the signature itself lasts (`browserMaxAge`), so
 *    a lapsed reader or the next person on a shared device can't reopen pages
 *    from the browser cache;
 *  - public: covers/roadmap art/blog images — shareable (social previews may embed them).
 */
export async function serveObject(
  request: Request,
  store: MediaStore,
  key: string,
  scope: "private" | "public",
  cache: EdgeCache | null,
  waitUntil: (p: Promise<unknown>) => void,
  browserMaxAge = 86_400,
): Promise<Response> {
  const cacheKey = mediaCacheKey(request.url, key);
  let res = cache ? await cache.match(cacheKey) : undefined;
  if (!res) {
    const obj = await store.get(key);
    if (obj === null) return new Response("Not found", { status: 404 });
    res = new Response(obj.body as BodyInit, {
      headers: {
        "Content-Type": obj.contentType,
        "Content-Length": String(obj.size),
        ETag: obj.etag,
        // Edge copy (Cache API honours max-age); the browser header is set below.
        "Cache-Control": "public, max-age=604800, immutable",
      },
    });
    if (cache) waitUntil(cache.put(cacheKey, res.clone()));
  }
  const headers = new Headers(res.headers);
  const maxAge = Math.max(0, Math.min(86_400, Math.floor(browserMaxAge)));
  headers.set("Cache-Control", scope === "private" ? `private, max-age=${maxAge}, immutable` : "public, max-age=86400");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", scope === "private" ? "same-origin" : "cross-origin");
  const etag = headers.get("ETag");
  if (etag && request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : res.body, { status: 200, headers });
}
