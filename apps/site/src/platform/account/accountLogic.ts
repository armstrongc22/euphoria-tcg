/**
 * Pure account helpers (no React, no Supabase): form validation, auth-error
 * copy, and how a reader's subscription state reads on screen. Everything the
 * account pages decide that can be unit-tested lives here.
 *
 * Display only: the Worker (GET /api/me) is the authority for verification and
 * premium access; nothing here grants anything.
 */
import type { GrantKind, Me } from "../types";

// ── Validation ───────────────────────────────────────────────────────────────

export const PASSWORD_MIN = 8;
/** Supabase (bcrypt) ignores bytes past 72; refuse rather than silently truncate. */
export const PASSWORD_MAX = 72;
export const DISPLAY_NAME_MAX = 40;

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function isValidEmail(email: string): boolean {
  const v = email.trim();
  return v.length > 0 && v.length <= 254 && EMAIL_RE.test(v);
}

/** Error message for a new password, or null when acceptable. */
export function passwordError(password: string): string | null {
  if (password.length === 0) return "Enter a password.";
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX) {
    return `Use at most ${PASSWORD_MAX} characters.`;
  }
  if (password.trim().length === 0) return "A password can't be only spaces.";
  return null;
}

export interface PasswordPairErrors {
  password?: string;
  confirm?: string;
}

/** Validates a new password and its confirmation field. Empty object = valid. */
export function validatePasswordPair(password: string, confirm: string): PasswordPairErrors {
  const out: PasswordPairErrors = {};
  const p = passwordError(password);
  if (p) out.password = p;
  if (confirm.length === 0) out.confirm = "Re-enter your password.";
  else if (confirm !== password) out.confirm = "The passwords don't match.";
  return out;
}

/**
 * Optional display name (reader_accounts.display_name: null or 1–40 chars).
 * Blank → null (cleared). Internal whitespace runs collapse to one space.
 */
export function parseDisplayName(raw: string): { value: string | null; error: string | null } {
  const v = raw.replace(/\s+/g, " ").trim();
  if (v === "") return { value: null, error: null };
  if ([...v].length > DISPLAY_NAME_MAX) {
    return { value: null, error: `Keep it to ${DISPLAY_NAME_MAX} characters or fewer.` };
  }
  return { value: v, error: null };
}

/** The one message a password-reset request ever shows (no account enumeration). */
export const RESET_CONFIRMATION =
  "If an account exists for that email, we’ve sent a link to reset your password. Check your inbox (and spam folder). The link expires after a short time.";

// ── Supabase Auth errors → friendly copy ─────────────────────────────────────

/** The parts of a supabase-js AuthError we read (kept structural for tests). */
export interface AuthErrorLike {
  message?: string;
  code?: string;
  status?: number;
  name?: string;
}

function isNetwork(e: AuthErrorLike): boolean {
  return (
    e.name === "AuthRetryableFetchError" ||
    e.status === 0 ||
    /failed to fetch|network/i.test(e.message ?? "")
  );
}

function isRateLimited(e: AuthErrorLike): boolean {
  return e.status === 429 || /rate_limit|over_.*_limit/.test(e.code ?? "");
}

/** True when a sign-up failed because the email already has an account. */
export function isAlreadyRegisteredError(e: AuthErrorLike | null | undefined): boolean {
  if (!e) return false;
  return (
    e.code === "user_already_exists" ||
    e.code === "email_exists" ||
    /already (registered|been registered)|user already exists/i.test(e.message ?? "")
  );
}

/**
 * With email confirmations ON, Supabase hides "already registered" by returning
 * an obfuscated user with no identities and no session.
 */
export function isObfuscatedExistingUser(
  user: { identities?: unknown[] | null } | null | undefined,
  hasSession: boolean,
): boolean {
  return !!user && !hasSession && Array.isArray(user.identities) && user.identities.length === 0;
}

export function signInErrorMessage(e: AuthErrorLike): string {
  if (isNetwork(e)) return "Couldn't reach the sign-in service. Check your connection and try again.";
  if (isRateLimited(e)) return "Too many attempts. Please wait a minute and try again.";
  if (e.code === "email_not_confirmed") {
    return "Please confirm your email address first: check your inbox for the confirmation link.";
  }
  if (e.code === "invalid_credentials" || /invalid login credentials/i.test(e.message ?? "")) {
    return "That email and password don't match. Check them and try again, or reset your password.";
  }
  if (e.code === "user_banned") return "This account can't sign in right now. Contact support for help.";
  return "Couldn't sign you in. Please try again.";
}

export function signUpErrorMessage(e: AuthErrorLike): string {
  if (isNetwork(e)) return "Couldn't reach the sign-up service. Check your connection and try again.";
  if (isRateLimited(e)) return "Too many sign-up attempts. Please wait a minute and try again.";
  if (e.code === "weak_password") {
    return e.message && e.message.length < 200
      ? e.message
      : "That password is too weak. Try a longer one.";
  }
  if (e.code === "email_address_invalid" || e.code === "validation_failed") {
    return "That email address can't be used. Check it and try again.";
  }
  if (e.code === "signup_disabled") return "New accounts are temporarily unavailable. Please try again later.";
  return "Couldn't create your account. Please try again.";
}

export function updatePasswordErrorMessage(e: AuthErrorLike): string {
  if (isNetwork(e)) return "Couldn't reach the account service. Check your connection and try again.";
  if (isRateLimited(e)) return "Too many attempts. Please wait a minute and try again.";
  if (e.code === "same_password") return "Choose a password that's different from your current one.";
  if (e.code === "weak_password") {
    return e.message && e.message.length < 200 ? e.message : "That password is too weak. Try a longer one.";
  }
  if (e.code === "reauthentication_needed" || e.code === "session_not_found" || e.status === 401) {
    return "For security, request a new reset link and use it to set your password.";
  }
  return "Couldn't update your password. Please try again.";
}

/**
 * Supabase appends auth failures to the redirect URL hash
 * (#error=access_denied&error_code=otp_expired&error_description=…).
 */
export function authErrorFromHash(hash: string): { code: string; description: string } | null {
  const h = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!h.includes("error")) return null;
  const q = new URLSearchParams(h);
  const code = q.get("error_code") ?? q.get("error");
  if (!code) return null;
  return { code, description: q.get("error_description") ?? "" };
}

// ── Platform API errors ──────────────────────────────────────────────────────

/** `code` of an ApiError-like value, else "error". */
export function apiErrorCode(e: unknown): string {
  if (e && typeof e === "object" && "code" in e && typeof (e as { code: unknown }).code === "string") {
    return (e as { code: string }).code;
  }
  return "error";
}

export function apiErrorStatus(e: unknown): number {
  if (e && typeof e === "object" && "status" in e && typeof (e as { status: unknown }).status === "number") {
    return (e as { status: number }).status;
  }
  return 0;
}

// ── Subscription state → display ─────────────────────────────────────────────

export type SubscriptionKind =
  | "grant"
  | "active"
  | "trialing"
  | "ending"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "paused"
  | "none";

export interface SubscriptionView {
  kind: SubscriptionKind;
  /** Short status line ("Active", "Payment issue — update your card"). */
  title: string;
  /** One sentence of detail; may be "". */
  detail: string;
  tone: "success" | "warn" | "info";
  /** Show the Subscribe action (if checkout is enabled server-side). */
  canSubscribe: boolean;
}

const BLOCKING = new Set(["active", "trialing", "past_due"]);

/** How each kind of grant is named to the reader (and in the dashboard). */
export const GRANT_KIND_LABEL: Record<GrantKind, string> = {
  complimentary: "Complimentary access",
  gift: "Gifted Premium",
  founding_member: "Founding member",
  substack_migration: "Carried over from Substack",
};

const DEFER_MIN_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Whether a reader covered by a dated grant can subscribe now, and when their
 * first payment would be taken (the Worker defers it to the grant's end; within
 * 48 hours of that, Stripe charges today: startsAt null). Null = can't subscribe.
 */
export function deferredSubscription(
  me: Pick<Me, "emailVerified" | "premium" | "billing">,
  premiumEnabled: boolean,
  now: number = Date.now(),
): { startsAt: string | null } | null {
  if (!premiumEnabled || !me.billing.checkoutEnabled || !me.emailVerified) return null;
  if (!me.premium.active || me.premium.source !== "grant") return null;
  const sub = me.premium.subscription;
  if (sub && BLOCKING.has(sub.status)) return null;
  const endsAt = me.premium.grant?.endsAt ?? null;
  if (!endsAt) return null; // no end: nothing to buy
  return { startsAt: Date.parse(endsAt) - now >= DEFER_MIN_MS ? endsAt : null };
}

/**
 * How the reader's premium state reads on the account page. `fmt` formats an
 * ISO date (injected so tests don't depend on the runtime locale).
 */
export function subscriptionView(premium: Me["premium"], fmt: (iso: string | null) => string): SubscriptionView {
  const sub = premium.subscription;
  const blocking = sub !== null && BLOCKING.has(sub.status);

  if (premium.active && premium.source === "grant") {
    const g = premium.grant ?? null;
    const until = g?.endsAt ? fmt(g.endsAt) : "";
    return {
      kind: "grant",
      title: (g && GRANT_KIND_LABEL[g.kind]) ?? "Complimentary access",
      detail: g?.endsAt
        ? `Premium is yours until ${until}, with nothing to pay. To keep reading after that, you can subscribe now: your first payment is taken when this access ends.`
        : "Premium is yours, with nothing to pay.",
      tone: "success",
      // A dated grant can be followed by a subscription that starts billing when it ends.
      canSubscribe: Boolean(g?.endsAt),
    };
  }

  if (!sub) {
    return premium.active
      ? { kind: "active", title: "Active", detail: "", tone: "success", canSubscribe: false }
      : {
          kind: "none",
          title: "Not subscribed",
          detail: "Free chapters and previews are open to everyone.",
          tone: "info",
          canSubscribe: true,
        };
  }

  const end = fmt(sub.currentPeriodEnd);
  switch (sub.status) {
    case "active":
    case "trialing":
      // Stripe marks a cancellation either way: cancel_at_period_end, or (the billing portal) cancel_at.
      if (sub.cancelAtPeriodEnd || sub.cancelAt) {
        const endsOn = fmt(sub.cancelAt ?? sub.currentPeriodEnd);
        return {
          kind: "ending",
          title: endsOn ? `Ends on ${endsOn}` : "Ending at the end of this period",
          detail: "Your subscription won't renew. You keep access until then; you can resume it in Manage billing.",
          tone: "warn",
          canSubscribe: false,
        };
      }
      return sub.status === "trialing"
        ? {
            kind: "trialing",
            title: "Trial",
            detail: end ? `Your trial runs until ${end}, then renews automatically.` : "Your trial is active.",
            tone: "success",
            canSubscribe: false,
          }
        : {
            kind: "active",
            title: "Active",
            detail: end ? `Renews on ${end}.` : "Renews automatically.",
            tone: "success",
            canSubscribe: false,
          };
    case "past_due":
    case "unpaid":
      return {
        kind: "past_due",
        title: "Payment issue — update your card",
        detail: premium.active
          ? "Your last payment didn't go through. Update your card in Manage billing to keep your access."
          : "Your last payment didn't go through, so Premium access is paused. Update your card in Manage billing.",
        tone: "warn",
        canSubscribe: false,
      };
    case "canceled": {
      const when = fmt(sub.currentPeriodEnd ?? sub.canceledAt);
      return {
        kind: "canceled",
        title: "Canceled",
        detail: when ? `Your subscription ended on ${when}. You can subscribe again any time.` : "You can subscribe again any time.",
        tone: "info",
        canSubscribe: !premium.active,
      };
    }
    case "paused":
      return {
        kind: "paused",
        title: "Paused",
        detail: "Your subscription is paused. Resume it in Manage billing.",
        tone: "info",
        canSubscribe: false,
      };
    case "incomplete":
    case "incomplete_expired":
      return {
        kind: "incomplete",
        title: "Checkout not completed",
        detail: "The last checkout didn't finish, so you weren't subscribed. You can try again.",
        tone: "info",
        canSubscribe: !premium.active && !blocking,
      };
    default:
      return {
        kind: premium.active ? "active" : "none",
        title: premium.active ? "Active" : "Not subscribed",
        detail: "",
        tone: premium.active ? "success" : "info",
        canSubscribe: !premium.active && !blocking,
      };
  }
}

/** Stripe test-mode hint: shown off the production domain only. */
export function showTestModeHint(livemode: boolean, hostname: string): boolean {
  if (livemode) return false;
  const h = hostname.toLowerCase();
  return !(h === "euphoriauniverse.com" || h.endsWith(".euphoriauniverse.com"));
}

// ── Premium call-to-action state (Premium page + account) ────────────────────

export type SubscribeStep =
  | "loading"
  | "disabled"
  /** Premium isn't sold where the visitor is (GET /api/premium/availability). */
  | "region_unavailable"
  | "signed_out"
  | "unavailable"
  | "active"
  | "unverified"
  | "ready";

export function subscribeStep(input: {
  settingsLoaded: boolean;
  premiumEnabled: boolean;
  authReady: boolean;
  signedIn: boolean;
  me: Pick<Me, "emailVerified" | "premium" | "billing"> | null;
  /** useAuth().meError: set only once /api/me has actually failed. */
  meError: string | null;
  /**
   * Whether Premium can be bought from the visitor's country: undefined while
   * the check is running, null if it couldn't be made (the server still
   * enforces it at checkout, so a failed check never blocks).
   */
  region?: { available: boolean } | null;
}): SubscribeStep {
  if (!input.settingsLoaded || !input.authReady) return "loading";
  if (input.signedIn && input.me?.premium.active) return "active";
  if (!input.premiumEnabled) return "disabled";
  if (input.region === undefined) return "loading";
  if (input.region && !input.region.available) return "region_unavailable";
  if (!input.signedIn) return "signed_out";
  if (!input.me) return input.meError ? "unavailable" : "loading";
  if (!input.me.billing.checkoutEnabled) return "disabled";
  const sub = input.me.premium.subscription;
  if (sub && BLOCKING.has(sub.status)) return "active";
  if (!input.me.emailVerified) return "unverified";
  return "ready";
}

/** Friendly copy for checkout failures from POST /api/billing/checkout. */
export function checkoutErrorMessage(code: string, fallback: string): string {
  switch (code) {
    case "email_not_verified":
      return "Verify your email address before subscribing. We can send you a new link.";
    case "already_subscribed":
      return "You already have an active subscription. Manage it from your account.";
    case "premium_disabled":
    case "not_configured":
      return "Subscriptions aren't open yet. Join the Founder List to hear when they are.";
    case "plan_unavailable":
      return "That plan isn't available right now. Please choose another.";
    case "already_premium":
      return "You already have Premium, so there's nothing to pay.";
    case "premium_unavailable_country":
      return fallback || "Premium isn't available in your country yet. Free chapters are open to everyone.";
    case "checkout_unavailable":
      return "Checkout is unavailable right now. You haven't been charged; please try again later.";
    case "rate_limited":
      return "Too many attempts. Please wait a minute and try again.";
    case "unauthorized":
      return "Please sign in again to continue.";
    default:
      return fallback;
  }
}

/** Stripe invoice status → reader-facing word. */
export function invoiceStatusLabel(status: string | null): string {
  switch (status) {
    case "paid":
      return "Paid";
    case "open":
      return "Due";
    case "void":
      return "Voided";
    case "uncollectible":
      return "Unpaid";
    case "draft":
      return "Pending";
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1) : "";
  }
}

// ── URLs ─────────────────────────────────────────────────────────────────────

/** Continue-reading link into the full-screen reader. */
export function readerHref(slug: string, page?: number | null): string {
  const base = `/manga/read/${encodeURIComponent(slug)}`;
  return page && page > 1 ? `${base}?page=${Math.floor(page)}` : base;
}

/** Only https links from the database are rendered as external hrefs. */
export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Removes one-shot query params (?welcome, ?checkout, ?session_id) and returns the rest. */
export function withoutParams(search: URLSearchParams, keys: readonly string[]): URLSearchParams {
  const next = new URLSearchParams(search);
  for (const k of keys) next.delete(k);
  return next;
}
