/**
 * Subscription purchase, self-service billing, and the Stripe webhook.
 *
 * Checkout preconditions (all server-side):
 *   - Stripe configured for this environment AND site setting premium_enabled;
 *   - signed in with a VERIFIED email (see routes/account.ts);
 *   - no subscription that is already active / trialing / past_due
 *     (prevents accidental double billing);
 *   - never charging for time the reader already has: an access grant with no
 *     end refuses checkout; one that ends later starts billing when it ends.
 * The body may name a plan, {"plan": "monthly" | "yearly"}; monthly is the
 * default, and yearly is refused unless its price is configured.
 *
 * If Stripe refuses the session (for example Managed Payments not yet approved
 * on the account) the reader gets a 503. It is never retried in another tax
 * mode: leaving Managed Payments is an owner decision (STRIPE_TAX_MODE).
 */
import type { RequestContext } from "../app";
import { priceForPlan } from "../billing/provider";
import { BillingSync, processWebhook } from "../billing/sync";
import { UNAVAILABLE_MESSAGE, paidCountryStatus, parseCountryPolicy } from "../billing/regions";
import { HttpError, badRequest, forbidden, json, notConfigured, readJson } from "../http";
import { isVerifiedFor } from "./account";

const BLOCKING_STATUSES = new Set(["active", "trialing", "past_due"]);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Stripe needs a trial to end at least 48 hours ahead… */
const DEFER_MIN_MS = 2 * DAY_MS;
/** …and at most two years ahead. */
const DEFER_MAX_MS = 730 * DAY_MS;

/** A Stripe error's type/code/message for the log (they never contain keys). */
function stripeErrorSummary(e: unknown): string {
  if (e && typeof e === "object") {
    const err = e as { type?: string; code?: string; message?: string };
    return [err.type, err.code, err.message].filter(Boolean).join(" / ") || "unknown error";
  }
  return String(e);
}

function requireBilling(ctx: RequestContext) {
  const billing = ctx.deps.billing;
  if (!billing || !ctx.cfg.stripe) throw notConfigured(`Billing (${ctx.cfg.stripeProblem ?? "Stripe"})`);
  return billing;
}

export async function checkout(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  const billing = requireBilling(ctx);
  const repo = ctx.repo();
  ctx.rateLimit("checkout", 10, 10 * 60 * 1000, user.id);

  const body = await readJson<{ plan?: unknown }>(ctx.request);
  const plan = body.plan ?? "monthly";
  if (plan !== "monthly" && plan !== "yearly") throw badRequest("invalid_plan");
  const priceId = priceForPlan(ctx.cfg.stripe!, plan);
  if (!priceId) throw new HttpError(400, "plan_unavailable", "That plan isn't available.");

  if ((await repo.getSetting<boolean>("premium_enabled")) !== true) {
    throw forbidden("premium_disabled", "Subscriptions are not open yet.");
  }
  const where = paidCountryStatus(parseCountryPolicy(await repo.getSetting("premium_countries")), ctx.country());
  if (!where.available) throw forbidden("premium_unavailable_country", UNAVAILABLE_MESSAGE[where.reason!]);
  if (!user.email) throw new HttpError(400, "email_required", "Add an email address to your account first.");
  if (!isVerifiedFor(await repo.getReaderAccount(user.id), user.email)) {
    throw forbidden("email_not_verified", "Verify your email address before subscribing.");
  }
  const subs = await repo.getSubscriptionsForUser(user.id, billing.livemode);
  if (subs.some((s) => BLOCKING_STATUSES.has(s.status))) {
    throw new HttpError(409, "already_subscribed", "You already have an active subscription. Manage it from your account.");
  }

  // Premium granted outside Stripe (gift, founding member, Substack migration…).
  const grant = await repo.getActiveGrant(user.id);
  let trialEnd: number | null = null;
  if (grant) {
    const remaining = (grant.ends_at ? Date.parse(grant.ends_at) : Number.POSITIVE_INFINITY) - ctx.nowMs();
    if (remaining > DEFER_MAX_MS) {
      throw new HttpError(409, "already_premium",
        grant.ends_at ? "Your Premium access is already covered for more than two years." : "You already have Premium with no end date.");
    }
    if (remaining >= DEFER_MIN_MS) trialEnd = Math.floor(Date.parse(grant.ends_at!) / 1000);
  }

  let session: { id: string; url: string };
  try {
    let customerId = await repo.getBillingCustomer(user.id, billing.livemode);
    if (!customerId) {
      const created = await billing.createCustomer(user.email, user.id);
      await repo.insertBillingCustomer(user.id, billing.livemode, created);
      // Re-read: if two requests raced, both converge on the stored mapping.
      customerId = (await repo.getBillingCustomer(user.id, billing.livemode)) ?? created;
    }
    session = await billing.createCheckoutSession({
      customerId,
      userId: user.id,
      priceId,
      trialEnd,
      successUrl: `${ctx.cfg.siteUrl}/account?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${ctx.cfg.siteUrl}/premium?checkout=cancelled`,
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error(`Checkout could not start (tax mode ${ctx.cfg.stripe!.taxMode}): ${stripeErrorSummary(e)}`);
    throw new HttpError(503, "checkout_unavailable",
      "Checkout is unavailable right now. You haven't been charged; please try again later.");
  }
  ctx.waitUntil(
    repo.insertAnalyticsEvent({
      event: "checkout_start", chapter_id: null, page: null, visitor_id: null, user_id: user.id, cta: "subscribe",
      referrer_host: null, utm_source: null, utm_medium: null, utm_campaign: null, country: ctx.country(),
    }).catch(() => undefined),
  );
  return json({ url: session.url, billingStartsAt: trialEnd ? new Date(trialEnd * 1000).toISOString() : null });
}

export async function portal(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  const billing = requireBilling(ctx);
  ctx.rateLimit("portal", 20, 10 * 60 * 1000, user.id);
  const customerId = await ctx.repo().getBillingCustomer(user.id, billing.livemode);
  if (!customerId) throw new HttpError(404, "no_billing_account", "There is no billing account for this user yet.");
  return json({ url: await billing.createPortalSession(customerId, `${ctx.cfg.siteUrl}/account`) });
}

/** Pulls the user's subscriptions straight from Stripe (checkout return, "refresh status"). */
export async function sync(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  const billing = requireBilling(ctx);
  ctx.rateLimit("billing-sync", 10, 60 * 1000, user.id);
  const repo = ctx.repo();
  const customerId = await repo.getBillingCustomer(user.id, billing.livemode);
  if (customerId) {
    await new BillingSync({ repo, billing, now: ctx.deps.now }).syncCustomer(customerId);
  }
  const active = await repo.hasPremiumAccess(user.id, billing.livemode, ctx.cfg.pastDueGraceDays);
  return json({ synced: customerId !== null, premium: { active } });
}

export async function webhook(ctx: RequestContext): Promise<Response> {
  const billing = requireBilling(ctx);
  const raw = await ctx.request.text();
  if (raw.length > 1_000_000) return json({ error: "payload_too_large" }, 413);
  const outcome = await processWebhook(
    { repo: ctx.repo(), billing, now: ctx.deps.now },
    raw,
    ctx.request.headers.get("stripe-signature"),
  );
  return json(outcome.body, outcome.status);
}

/**
 * GET /api/premium/availability: whether this visitor may start a paid checkout
 * from where they are (IP country, site setting premium_countries). Public; the
 * answer depends on the visitor's network, so it must never be cached (it isn't:
 * every API response is no-store).
 */
export async function availability(ctx: RequestContext): Promise<Response> {
  ctx.rateLimit("premium-availability", 60, 60 * 1000, ctx.clientKey());
  const repo = ctx.repo();
  const enabled = (await repo.getSetting<boolean>("premium_enabled")) === true;
  const where = paidCountryStatus(parseCountryPolicy(await repo.getSetting("premium_countries")), ctx.country());
  return json(
    {
      enabled,
      country: where.country,
      available: where.available,
      reason: where.reason,
      message: where.reason ? UNAVAILABLE_MESSAGE[where.reason] : null,
    },
  ); // API responses are Cache-Control: no-store by default (http.ts)
}
