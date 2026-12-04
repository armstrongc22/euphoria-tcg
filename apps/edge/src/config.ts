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

import { checkSupabaseTarget, legacyKeyClaims } from "./target";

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
  /** The project SUPABASE_URL must point at (a ref, not a secret). See target.ts. */
  SUPABASE_PROJECT_REF?: string;
  /** The production project's ref: outside production, SUPABASE_URL must differ from it. */
  PRODUCTION_SUPABASE_PROJECT_REF?: string;
  STRIPE_MODE?: string;
  STRIPE_PRICE_ID?: string;
  STRIPE_PRICE_ID_YEARLY?: string;
  STRIPE_TAX_MODE?: string;
  STRIPE_PROMOTION_CODES?: string;
  PAST_DUE_GRACE_DAYS?: string;
  MEDIA_URL_TTL_SECONDS?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  SUPPORT_EMAIL?: string;
  /** Where admin unlock codes go (step 3 of the admin sign-in), e.g. admin@euphoriauniverse.com. */
  ADMIN_CODE_EMAIL?: string;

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
  /** STRIPE_PROMOTION_CODES=on shows Checkout's promotion-code field (off by default). */
  promotionCodes: boolean;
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
  /** Explains why supabase is null although SUPABASE_URL is set (never secrets). */
  supabaseProblem: string | null;
  stripe: StripeConfig | null;
  /** Explains why stripe is null (shown in /api/health, never secrets). */
  stripeProblem: string | null;
  email: EmailConfig | null;
  /** The mailbox that receives admin unlock codes; null = the admin dashboard can't be unlocked. */
  adminCodeEmail: string | null;
  mediaSigningKey: string | null;
  mediaUrlTtlSeconds: number;
  pastDueGraceDays: number;
}

function clean(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Minimum MEDIA_SIGNING_KEY length outside development (32 bytes of base64 is 44 characters). */
export const MIN_SIGNING_KEY_LENGTH = 32;

/**
 * Which billing mode decides entitlement. With Stripe configured it's the
 * configured mode; without it, production counts live rows only (a stray
 * test-mode subscription must never unlock Premium there).
 */
export function entitlementLivemode(cfg: Pick<Config, "stripe" | "environment">): boolean {
  return cfg.stripe ? cfg.stripe.livemode : cfg.environment === "production";
}

function intIn(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export function loadConfig(env: Env): Config {
  // Fail closed: only an explicit "development" or "staging" relaxes anything.
  // A missing or mistyped ENVIRONMENT (e.g. "prod") is treated as production,
  // so it can never expose the dev outbox or accept test payments by accident.
  const environment: Environment =
    env.ENVIRONMENT === "development" || env.ENVIRONMENT === "staging" ? env.ENVIRONMENT : "production";

  const siteUrl = (clean(env.PUBLIC_SITE_URL) ?? "http://localhost:5173").replace(/\/+$/, "");

  const supabaseUrl = clean(env.SUPABASE_URL)?.replace(/\/+$/, "") ?? null;
  const anonKey = clean(env.SUPABASE_ANON_KEY);
  const serviceRoleKey = clean(env.SUPABASE_SERVICE_ROLE_KEY);
  // Fail closed: development and staging may only reach a declared project that
  // is provably not production (target.ts), and a secret key never sits in the
  // SUPABASE_ANON_KEY var (vars are visible in the Cloudflare dashboard).
  let supabaseProblem: string | null = null;
  if (supabaseUrl && anonKey && serviceRoleKey) {
    const target = checkSupabaseTarget({
      environment,
      url: supabaseUrl,
      keys: [anonKey, serviceRoleKey],
      declaredRef: env.SUPABASE_PROJECT_REF,
      productionRef: env.PRODUCTION_SUPABASE_PROJECT_REF,
    });
    if (!target.ok) supabaseProblem = target.problem;
    else if (/^sb_secret_/.test(anonKey) || legacyKeyClaims(anonKey)?.role === "service_role") {
      supabaseProblem = "SUPABASE_ANON_KEY holds a secret key: use the anon or publishable key there";
    } else if (/^sb_publishable_/.test(serviceRoleKey) || legacyKeyClaims(serviceRoleKey)?.role === "anon") {
      supabaseProblem = "SUPABASE_SERVICE_ROLE_KEY holds a public key: use the service_role or a secret key";
    }
  } else if (supabaseUrl) {
    supabaseProblem = "SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required";
  }
  const supabase: SupabaseConfig | null =
    supabaseUrl && anonKey && serviceRoleKey && supabaseProblem === null
      ? { url: supabaseUrl, anonKey, serviceRoleKey, jwtSecret: clean(env.SUPABASE_JWT_SECRET) }
      : null;

  // Stripe: test and live are kept apart by construction. The key prefix must
  // agree with STRIPE_MODE, and production takes live payments only: a test
  // key there would let anyone unlock real Premium with a test card.
  // Rehearsals belong on staging.
  let stripe: StripeConfig | null = null;
  let stripeProblem: string | null = null;
  const secretKey = clean(env.STRIPE_SECRET_KEY);
  const priceId = clean(env.STRIPE_PRICE_ID);
  const yearlyPriceId = clean(env.STRIPE_PRICE_ID_YEARLY);
  const mode = clean(env.STRIPE_MODE) ?? "test";
  // Live payments never fall back to a tax mode by default: managed_payments is
  // the planned mode, and stripe_tax or none is an owner decision made in config.
  const taxModeSet = clean(env.STRIPE_TAX_MODE);
  const taxModeRaw = taxModeSet ?? "none";
  const promotionCodes = clean(env.STRIPE_PROMOTION_CODES) ?? "off";
  const taxMode: TaxMode | null =
    taxModeRaw === "none" || taxModeRaw === "stripe_tax" || taxModeRaw === "managed_payments"
      ? taxModeRaw
      : null;
  if (!secretKey || !priceId) {
    stripeProblem = "STRIPE_SECRET_KEY and STRIPE_PRICE_ID are required";
  } else if (mode !== "test" && mode !== "live") {
    stripeProblem = "STRIPE_MODE must be 'test' or 'live'";
  } else if (environment === "production" && mode !== "live") {
    stripeProblem = "production takes live payments only: set STRIPE_MODE=live with a live key (rehearse on staging)";
  } else if (mode === "live" && taxModeSet === null) {
    stripeProblem = "STRIPE_TAX_MODE must be set explicitly for live payments (managed_payments is the planned mode)";
  } else if (taxMode === null) {
    stripeProblem = "STRIPE_TAX_MODE must be none | stripe_tax | managed_payments";
  } else if (promotionCodes !== "on" && promotionCodes !== "off") {
    stripeProblem = "STRIPE_PROMOTION_CODES must be on or off";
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
        promotionCodes: promotionCodes === "on",
      };
    }
  }

  const provider: EmailProvider = env.EMAIL_PROVIDER === "resend" ? "resend" : "log";
  const from = clean(env.EMAIL_FROM);
  const resendApiKey = clean(env.RESEND_API_KEY);
  // The log mailer writes whole messages, verification links included, to the
  // console (and the dev outbox): development only. Elsewhere email is either
  // really sent (Resend) or not configured at all.
  const email: EmailConfig | null =
    provider === "log"
      ? environment === "development"
        ? { provider, from: from ?? "EUPHORIA <dev@localhost>", replyTo: clean(env.EMAIL_REPLY_TO), resendApiKey: null }
        : null
      : from && resendApiKey
        ? { provider, from, replyTo: clean(env.EMAIL_REPLY_TO), resendApiKey }
        : null;

  // One plain address, nothing that could smuggle extra recipients or headers.
  const adminCode = clean(env.ADMIN_CODE_EMAIL);
  const adminCodeEmail = adminCode && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i.test(adminCode) ? adminCode.toLowerCase() : null;

  // Signed media URLs are only as strong as this key: outside development it
  // must be long (e.g. `openssl rand -base64 48`), or media signing stays off.
  const signingKey = clean(env.MEDIA_SIGNING_KEY);
  const mediaSigningKey = signingKey && (environment === "development" || signingKey.length >= MIN_SIGNING_KEY_LENGTH)
    ? signingKey
    : null;

  return {
    environment,
    siteUrl,
    supportEmail: clean(env.SUPPORT_EMAIL),
    supabase,
    supabaseProblem,
    stripe,
    stripeProblem,
    email,
    adminCodeEmail,
    mediaSigningKey,
    mediaUrlTtlSeconds: intIn(env.MEDIA_URL_TTL_SECONDS, 900, 60, 3600),
    pastDueGraceDays: intIn(env.PAST_DUE_GRACE_DAYS, 7, 0, 30),
  };
}

/** Non-secret summary for /api/health and the launch checklist. */
export function describeConfig(cfg: Config, hasMediaBucket: boolean): Record<string, unknown> {
  return {
    environment: cfg.environment,
    supabase: cfg.supabase !== null,
    ...(cfg.supabaseProblem ? { supabaseProblem: cfg.supabaseProblem } : {}),
    stripe: cfg.stripe === null
      ? { configured: false, problem: cfg.stripeProblem }
      : {
          configured: true,
          livemode: cfg.stripe.livemode,
          taxMode: cfg.stripe.taxMode,
          promotionCodes: cfg.stripe.promotionCodes,
          plans: cfg.stripe.yearlyPriceId ? ["monthly", "yearly"] : ["monthly"],
          webhook: cfg.stripe.webhookSecret !== null,
        },
    email: cfg.email === null ? false : cfg.email.provider,
    // Admin unlock codes need both a mailer and the admin mailbox.
    adminCodes: cfg.email !== null && cfg.adminCodeEmail !== null,
    mediaSigning: cfg.mediaSigningKey !== null,
    mediaBucket: hasMediaBucket,
  };
}
