/**
 * Account state and email verification.
 *
 * Email confirmation stays OFF in Supabase (ENGINE_LOCK §4 protects the beta's
 * sign-up flow), so the manga platform proves address ownership itself: a
 * random one-time token (stored only as its SHA-256) is emailed as a link to
 * /account/verify; that SPA page POSTs the token back (a GET would let mail
 * scanners that prefetch links consume it). Checkout requires a verified email.
 */
import { entitlementLivemode } from "../config";
import type { RequestContext } from "../app";
import { HttpError, badRequest, forbidden, json, notConfigured, readJson } from "../http";
import { offeredPlans } from "../billing/provider";
import { devOutbox, escapeHtml } from "../mailer";

export function isVerifiedFor(
  account: { email_verified_at: string | null; verified_email: string | null } | null,
  email: string | null,
): boolean {
  return (
    account !== null &&
    account.email_verified_at !== null &&
    email !== null &&
    (account.verified_email ?? "").toLowerCase() === email.toLowerCase()
  );
}

const ACTIVE_STATUSES = new Set(["active", "trialing", "past_due"]);

export async function me(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  // Seven queries per call: generous for a reader, a wall for a script.
  ctx.rateLimit("me", 120, 60_000, user.id);
  const repo = ctx.repo();
  const stripe = ctx.cfg.stripe;
  const livemode = entitlementLivemode(ctx.cfg);
  const [account, isAdmin, premiumEnabled, subs, entitled, customerId, grant] = await Promise.all([
    repo.getReaderAccount(user.id),
    repo.isAdmin(user.token),
    repo.getSetting<boolean>("premium_enabled"),
    repo.getSubscriptionsForUser(user.id, livemode),
    repo.hasPremiumAccess(user.id, livemode, ctx.cfg.pastDueGraceDays),
    repo.getBillingCustomer(user.id, livemode),
    repo.getActiveGrant(user.id),
  ]);
  const current = subs.find((s) => ACTIVE_STATUSES.has(s.status)) ?? subs[0] ?? null;
  return json({
    user: { id: user.id, email: user.email },
    emailVerified: isVerifiedFor(account, user.email),
    /** False while the Worker has no email sender: the site then hides the verification prompts. */
    emailVerificationAvailable: ctx.deps.mailer !== null,
    admin: { isAdmin, aal: user.aal },
    premium: {
      active: entitled,
      source: entitled ? (current && ACTIVE_STATUSES.has(current.status) ? "subscription" : "grant") : null,
      /** Premium granted outside Stripe, whether or not a subscription also exists. */
      grant: grant ? { kind: grant.kind, endsAt: grant.ends_at } : null,
      subscription: current
        ? {
            status: current.status,
            currentPeriodEnd: current.current_period_end,
            cancelAtPeriodEnd: current.cancel_at_period_end,
            // The billing portal cancels by setting cancel_at (the period end), not cancel_at_period_end.
            cancelAt: current.cancel_at,
            canceledAt: current.canceled_at,
          }
        : null,
    },
    billing: {
      checkoutEnabled: premiumEnabled === true && stripe !== null,
      plans: stripe ? offeredPlans(stripe) : [],
      livemode,
      hasCustomer: customerId !== null,
    },
  });
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

function tokenString(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sendVerification(ctx: RequestContext): Promise<Response> {
  const user = await ctx.requireUser();
  if (!user.email) throw badRequest("email_required", "This account has no email address.");
  if (!ctx.deps.mailer) throw notConfigured("Email");
  ctx.rateLimit("verify-send", 5, 60 * 60 * 1000, user.id);
  const repo = ctx.repo();

  const account = await repo.getReaderAccount(user.id);
  if (isVerifiedFor(account, user.email)) return json({ sent: false, alreadyVerified: true });

  const now = ctx.nowMs();
  const recent = await repo.countRecentVerificationTokens(user.id, new Date(now - 60 * 60 * 1000).toISOString());
  if (recent.count >= 5) throw new HttpError(429, "rate_limited", "Too many verification emails. Try again later.");
  if (recent.latest && now - Date.parse(recent.latest) < 60 * 1000) {
    throw new HttpError(429, "rate_limited", "Please wait a minute before requesting another email.");
  }

  const token = tokenString(ctx.deps.randomBytes(32));
  await repo.insertVerificationToken({
    token_hash: await sha256Hex(token),
    user_id: user.id,
    email: user.email.toLowerCase(),
    expires_at: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
  });

  const link = `${ctx.cfg.siteUrl}/account/verify?token=${encodeURIComponent(token)}`;
  const support = ctx.cfg.supportEmail;
  await ctx.deps.mailer.send({
    to: user.email,
    subject: "Verify your EUPHORIA email",
    text:
      `Confirm this email address for your EUPHORIA account:\n\n${link}\n\n` +
      `The link expires in 24 hours. If you didn't create an account, ignore this email.` +
      (support ? `\n\nQuestions? ${support}` : ""),
    html:
      `<p>Confirm this email address for your EUPHORIA account:</p>` +
      `<p><a href="${escapeHtml(link)}">Verify my email</a></p>` +
      `<p>The link expires in 24 hours. If you didn't create an account, ignore this email.</p>` +
      (support ? `<p>Questions? <a href="mailto:${escapeHtml(support)}">${escapeHtml(support)}</a></p>` : ""),
  });
  return json({ sent: true });
}

/**
 * POST /api/account/verification/confirm { token }. The reader must be signed
 * in as the account that asked for the link: whoever merely holds the mailbox
 * can't verify (and claim grants for) an account someone else registered.
 */
export async function confirmVerification(ctx: RequestContext): Promise<Response> {
  ctx.rateLimit("verify-confirm", 20, 10 * 60 * 1000);
  const user = await ctx.requireUser();
  const body = await readJson<{ token?: unknown }>(ctx.request);
  if (typeof body.token !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(body.token)) {
    throw badRequest("invalid_token");
  }
  const result = await ctx.repo().consumeVerificationToken(await sha256Hex(body.token), user.id);
  if (!result.ok && result.reason === "wrong_account") {
    throw forbidden("wrong_account",
      "This link was sent for a different EUPHORIA account. Sign in to the account that asked for it, then open the link again.");
  }
  if (!result.ok) {
    throw new HttpError(410, "invalid_or_expired", "This verification link is invalid or has expired.");
  }
  return json({ verified: true, email: result.email ?? null });
}

/** Local email capture. Development only — 404 everywhere else. */
export async function devOutboxRoute(ctx: RequestContext): Promise<Response> {
  if (ctx.cfg.environment !== "development" || ctx.cfg.email?.provider !== "log") {
    return json({ error: "not_found" }, 404);
  }
  return json({ messages: devOutbox });
}
