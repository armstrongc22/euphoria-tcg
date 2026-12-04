/**
 * The Worker application: dependency container, request context, and router.
 *
 * Only /api/* and /media/* reach this code (wrangler.jsonc run_worker_first);
 * every other path is served as a static asset without invoking the Worker,
 * which keeps the existing site, /beta/, and the SPA exactly as they were.
 */
import type { Config } from "./config";
import { describeConfig } from "./config";
import type { Repo } from "./db";
import type { TokenVerifier, AuthUser } from "./auth";
import type { EdgeCache, MediaSigner, MediaStore } from "./media";
import type { Mailer } from "./mailer";
import type { BillingProvider } from "./billing/provider";
import { RateLimiter } from "./ratelimit";
import { HttpError, bearerToken, errorResponse, json, notConfigured, unauthorized } from "./http";
import * as account from "./routes/account";
import * as manga from "./routes/manga";
import * as billing from "./routes/billing";
import * as admin from "./routes/admin";
import * as adminUnlock from "./routes/adminUnlock";
import * as events from "./routes/events";

export interface AppDeps {
  cfg: Config;
  repo: Repo | null;
  verifier: TokenVerifier | null;
  store: MediaStore | null;
  signer: MediaSigner | null;
  billing: BillingProvider | null;
  mailer: Mailer | null;
  cache: EdgeCache | null;
  limiter: RateLimiter;
  now: () => Date;
  randomBytes: (n: number) => Uint8Array;
}

export class RequestContext {
  readonly url: URL;
  private userPromise: Promise<AuthUser | null> | null = null;

  constructor(
    readonly request: Request,
    readonly deps: AppDeps,
    readonly waitUntil: (p: Promise<unknown>) => void,
  ) {
    this.url = new URL(request.url);
  }

  get cfg(): Config {
    return this.deps.cfg;
  }

  nowMs(): number {
    return this.deps.now().getTime();
  }

  /** Client address for rate limiting (Cloudflare sets CF-Connecting-IP). */
  /** Rate-limit key for the client: its IPv4 address, or its IPv6 /64. */
  clientKey(): string {
    return clientKeyFor(this.request.headers.get("cf-connecting-ip"));
  }

  country(): string | null {
    const cf = (this.request as unknown as { cf?: { country?: unknown } }).cf;
    return typeof cf?.country === "string" && cf.country.length === 2 ? cf.country : null;
  }

  repo(): Repo {
    if (!this.deps.repo) throw notConfigured("Supabase");
    return this.deps.repo;
  }

  /** The signed-in user, or null (invalid/expired tokens count as signed out). */
  user(): Promise<AuthUser | null> {
    if (this.userPromise === null) {
      const token = bearerToken(this.request);
      this.userPromise = token && this.deps.verifier ? this.deps.verifier.verify(token) : Promise.resolve(null);
    }
    return this.userPromise;
  }

  async requireUser(): Promise<AuthUser> {
    if (!this.deps.verifier) throw notConfigured("Supabase");
    const u = await this.user();
    if (!u || u.isAnonymous) throw unauthorized();
    return u;
  }

  rateLimit(bucket: string, max: number, windowMs: number, key = this.clientKey()): void {
    if (!this.deps.limiter.allow(`${bucket}:${key}`, max, windowMs, this.nowMs())) {
      throw new HttpError(429, "rate_limited", "Too many requests. Please wait a minute and try again.");
    }
  }
}

/**
 * One home or phone gets a whole IPv6 /64, so keying by the full address lets
 * a single client rotate past every limit. IPv4 addresses are used as they are.
 */
export function clientKeyFor(ip: string | null): string {
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  const lower = ip.toLowerCase();
  let groups: string[];
  if (lower.includes("::")) {
    const [head = "", tail = ""] = lower.split("::", 2);
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    groups = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  } else {
    groups = lower.split(":");
  }
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

type Handler = (ctx: RequestContext, params: Record<string, string>) => Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" + path.replace(/:([a-zA-Z]+)(\*)?/g, (_m, key: string, star?: string) => {
      keys.push(key);
      return star ? "(.+)" : "([^/]+)";
    }) + "$",
  );
  return { method, pattern, keys, handler };
}

const ROUTES: Route[] = [
  route("GET", "/api/health", async (ctx) =>
    json({ ok: true, ...describeConfig(ctx.cfg, ctx.deps.store !== null) })),

  route("GET", "/api/me", account.me),
  route("POST", "/api/account/verification", account.sendVerification),
  route("POST", "/api/account/verification/confirm", account.confirmVerification),
  route("GET", "/api/dev/outbox", account.devOutboxRoute),

  route("GET", "/api/chapters/:slug/manifest", manga.manifest),
  route("GET", "/media/s/:key*", manga.signedMedia),
  route("HEAD", "/media/s/:key*", manga.signedMedia),
  route("GET", "/media/p/:assetId", manga.publicMedia),
  route("HEAD", "/media/p/:assetId", manga.publicMedia),

  route("POST", "/api/billing/checkout", billing.checkout),
  route("GET", "/api/premium/availability", billing.availability),
  route("POST", "/api/billing/portal", billing.portal),
  route("POST", "/api/billing/sync", billing.sync),
  route("POST", "/api/stripe/webhook", billing.webhook),

  route("PUT", "/api/admin/assets", admin.uploadAsset),
  route("DELETE", "/api/admin/assets/:assetId", admin.deleteAsset),
  route("POST", "/api/admin/media-urls", admin.mediaUrls),
  route("GET", "/api/admin/status", admin.status),
  route("GET", "/api/admin/billing-check", admin.billingCheck),
  route("POST", "/api/admin/setup/code", adminUnlock.setupCode),
  route("POST", "/api/admin/setup/pin", adminUnlock.setupPin),
  route("POST", "/api/admin/unlock/pin", adminUnlock.unlockPin),
  route("POST", "/api/admin/unlock/code", adminUnlock.unlockCode),
  route("POST", "/api/admin/pin", adminUnlock.changePin),
  route("POST", "/api/admin/lock", adminUnlock.lock),

  route("POST", "/api/events", events.ingest),
];

export function createApp(deps: AppDeps) {
  return {
    async fetch(request: Request, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
      const ctx = new RequestContext(request, deps, waitUntil);
      const path = ctx.url.pathname;
      let methodMismatch = false;
      for (const r of ROUTES) {
        const m = r.pattern.exec(path);
        if (!m) continue;
        if (r.method !== request.method) {
          methodMismatch = true;
          continue;
        }
        const params: Record<string, string> = {};
        try {
          r.keys.forEach((k, i) => {
            params[k] = decodeURIComponent(m[i + 1] ?? "");
          });
        } catch {
          return json({ error: "not_found" }, 404); // malformed %-escape
        }
        try {
          return await r.handler(ctx, params);
        } catch (e) {
          return errorResponse(e);
        }
      }
      if (methodMismatch) return json({ error: "method_not_allowed" }, 405);
      return json({ error: "not_found" }, 404);
    },
  };
}
