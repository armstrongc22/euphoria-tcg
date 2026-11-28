/**
 * Environment-driven configuration for the EUPHORIA edge Worker.
 *
 * The same code runs in local development (wrangler dev + Miniflare R2), staging
 * (free Supabase project, Stripe sandbox) and production (Supabase Pro, R2,
 * Stripe live). Only these values differ. Nothing here is hardcoded per
 * environment, and secrets only ever arrive as Worker secrets / .dev.vars.
 *
 * Every feature degrades to a 503 "not_configured" response when its settings
 * are missing, so a deploy without (say) Stripe keys can never half-work.
 */

/** Raw bindings + vars + secrets as Cloudflare hands them to the Worker. */
export interface Env {
  // Bindings
  ASSETS?: { fetch(request: Request): Promise<Response> };
  MEDIA?: R2Bucket;

  // Plain vars (wrangler.jsonc "vars" or .dev.vars)
  ENVIRONMENT?: string;
  PUBLIC_SITE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  STRIPE_MODE?: string;
  STRIPE_PRICE_ID?: string;
  STRIPE_PRICE_ID_YEARLY?: string;
  STRIPE_TAX_MODE?: string;
  PAST_DUE_GRACE_DAYS?: string;
  MEDIA_URL_TTL_SECONDS?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  SUPPORT_EMAIL?: string;

  // Secrets
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_JWT_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  MEDIA_SIGNING_KEY?: string;
  RESEND_API_KEY?: string;
}

export type Environment = "development" | "staging" | "production";
export type TaxMode = "none" | "stripe_tax" | "managed_payments";
export type EmailProvider = "log" | "resend";

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  /** Only for legacy HS256 projects; asymmetric projects verify via JWKS. */
  jwtSecret: string | null;
}

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string | null;
  /** The monthly price (STRIPE_PRICE_ID). */
  priceId: string;
  /** The yearly price (STRIPE_PRICE_ID_YEARLY); null = only monthly is offered. */
  yearlyPriceId: string | null;
  livemode: boolean;
  taxMode: TaxMode;
}

export interface EmailConfig {
  provider: EmailProvider;
  from: string;
  replyTo: string | null;
  resendApiKey: string | null;
}

export interface Config {
  environment: Environment;
  siteUrl: string;
  supportEmail: string | null;
  supabase: SupabaseConfig | null;
  stripe: StripeConfig | null;
  /** Explains why stripe is null (shown in /api/health, never secrets). */
  stripeProblem: string | null;
  email: EmailConfig | null;
  mediaSigningKey: string | null;
  mediaUrlTtlSeconds: number;
  pastDueGraceDays: number;
}

function clean(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

function intIn(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export function loadConfig(env: Env): Config {
  const environment: Environment =
    env.ENVIRONMENT === "production" || env.ENVIRONMENT === "staging"
      ? env.ENVIRONMENT
      : "development";

  const siteUrl = (clean(env.PUBLIC_SITE_URL) ?? "http://localhost:5173").replace(/\/+$/, "");

  const supabaseUrl = clean(env.SUPABASE_URL)?.replace(/\/+$/, "") ?? null;
  const anonKey = clean(env.SUPABASE_ANON_KEY);
  const serviceRoleKey = clean(env.SUPABASE_SERVICE_ROLE_KEY);
  const supabase: SupabaseConfig | null =
    supabaseUrl && anonKey && serviceRoleKey
      ? { url: supabaseUrl, anonKey, serviceRoleKey, jwtSecret: clean(env.SUPABASE_JWT_SECRET) }
      : null;

  // Stripe: test and live are kept apart by construction. The key prefix must
  // agree with STRIPE_MODE, and production refuses test keys outright unless
  // STRIPE_MODE explicitly says "test" (a deliberate dark-launch rehearsal).
  let stripe: StripeConfig | null = null;
  let stripeProblem: string | null = null;
  const secretKey = clean(env.STRIPE_SECRET_KEY);
  const priceId = clean(env.STRIPE_PRICE_ID);
  const yearlyPriceId = clean(env.STRIPE_PRICE_ID_YEARLY);
  const mode = clean(env.STRIPE_MODE) ?? "test";
  const taxModeRaw = clean(env.STRIPE_TAX_MODE) ?? "none";
  const taxMode: TaxMode | null =
    taxModeRaw === "none" || taxModeRaw === "stripe_tax" || taxModeRaw === "managed_payments"
      ? taxModeRaw
      : null;
  if (!secretKey || !priceId) {
    stripeProblem = "STRIPE_SECRET_KEY and STRIPE_PRICE_ID are required";
  } else if (mode !== "test" && mode !== "live") {
    stripeProblem = "STRIPE_MODE must be 'test' or 'live'";
  } else if (taxMode === null) {
    stripeProblem = "STRIPE_TAX_MODE must be none | stripe_tax | managed_payments";
  } else {
    const keyIsLive = /^(sk|rk)_live_/.test(secretKey);
    const keyIsTest = /^(sk|rk)_test_/.test(secretKey);
    if (mode === "live" && !keyIsLive) {
      stripeProblem = "STRIPE_MODE=live but the secret key is not a live key";
    } else if (mode === "test" && !keyIsTest) {
      stripeProblem = "STRIPE_MODE=test but the secret key is not a test key";
    } else if (!/^price_/.test(priceId)) {
      stripeProblem = "STRIPE_PRICE_ID must be a price_… id";
    } else if (yearlyPriceId !== null && (!/^price_/.test(yearlyPriceId) || yearlyPriceId === priceId)) {
      stripeProblem = "STRIPE_PRICE_ID_YEARLY must be a price_… id different from STRIPE_PRICE_ID";
    } else {
      stripe = {
        secretKey,
        webhookSecret: clean(env.STRIPE_WEBHOOK_SECRET),
        priceId,
        yearlyPriceId,
        livemode: mode === "live",
        taxMode,
      };
    }
  }

  const provider: EmailProvider = env.EMAIL_PROVIDER === "resend" ? "resend" : "log";
  const from = clean(env.EMAIL_FROM);
  const resendApiKey = clean(env.RESEND_API_KEY);
  const email: EmailConfig | null =
    provider === "log"
      ? { provider, from: from ?? "EUPHORIA <dev@localhost>", replyTo: clean(env.EMAIL_REPLY_TO), resendApiKey: null }
      : from && resendApiKey
        ? { provider, from, replyTo: clean(env.EMAIL_REPLY_TO), resendApiKey }
        : null;

  return {
    environment,
    siteUrl,
    supportEmail: clean(env.SUPPORT_EMAIL),
    supabase,
    stripe,
    stripeProblem,
    email,
    mediaSigningKey: clean(env.MEDIA_SIGNING_KEY),
    mediaUrlTtlSeconds: intIn(env.MEDIA_URL_TTL_SECONDS, 900, 60, 3600),
    pastDueGraceDays: intIn(env.PAST_DUE_GRACE_DAYS, 7, 0, 30),
  };
}

/** Non-secret summary for /api/health and the launch checklist. */
export function describeConfig(cfg: Config, hasMediaBucket: boolean): Record<string, unknown> {
  return {
    environment: cfg.environment,
    supabase: cfg.supabase !== null,
    stripe: cfg.stripe === null
      ? { configured: false, problem: cfg.stripeProblem }
      : {
          configured: true,
          livemode: cfg.stripe.livemode,
          taxMode: cfg.stripe.taxMode,
          plans: cfg.stripe.yearlyPriceId ? ["monthly", "yearly"] : ["monthly"],
          webhook: cfg.stripe.webhookSecret !== null,
        },
    email: cfg.email === null ? false : cfg.email.provider,
    mediaSigning: cfg.mediaSigningKey !== null,
    mediaBucket: hasMediaBucket,
  };
}
