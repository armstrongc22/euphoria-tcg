/**
 * Cloudflare Worker entry point.
 *
 * Wires real adapters from the environment (see config.ts). Static assets are
 * served by Cloudflare before this code runs; only paths matched by
 * `assets.run_worker_first` in wrangler.jsonc (/api/*, /media/*) arrive here.
 */
import { createApp, type AppDeps } from "./app";
import { SupabaseTokenVerifier } from "./auth";
import { StripeBillingProvider } from "./billing/provider";
import { loadConfig, type Env } from "./config";
import { runScheduled } from "./cron";
import { SupabaseRepo } from "./db";
import { LogMailer, ResendMailer } from "./mailer";
import { MediaSigner, R2MediaStore, type EdgeCache } from "./media";
import { RateLimiter } from "./ratelimit";

// Per-isolate singletons (cheap to keep; config is re-read per request so a
// secret rotation takes effect on the next request).
const limiter = new RateLimiter();

function buildDeps(env: Env): AppDeps {
  const cfg = loadConfig(env);
  const defaultCache = (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches?.default ?? null;
  return {
    cfg,
    repo: cfg.supabase ? new SupabaseRepo(cfg.supabase) : null,
    verifier: cfg.supabase ? new SupabaseTokenVerifier(cfg.supabase) : null,
    store: env.MEDIA ? new R2MediaStore(env.MEDIA) : null,
    signer: cfg.mediaSigningKey ? new MediaSigner(cfg.mediaSigningKey) : null,
    billing: cfg.stripe ? new StripeBillingProvider(cfg.stripe) : null,
    mailer: cfg.email ? (cfg.email.provider === "resend" ? new ResendMailer(cfg.email) : new LogMailer(cfg.email)) : null,
    // The Cache API is only effective on a custom domain; elsewhere it is a no-op.
    cache: cfg.environment === "production" ? defaultCache : null,
    limiter,
    now: () => new Date(),
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/api/") && !path.startsWith("/media/")) {
      // Defensive: if routing ever sends a non-API path here, behave exactly
      // like the static site would.
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }
    return createApp(buildDeps(env)).fetch(request, (p) => ctx.waitUntil(p));
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runScheduled(buildDeps(env)).then((r) => console.log("scheduled maintenance", JSON.stringify(r))),
    );
  },
} satisfies ExportedHandler<Env>;
