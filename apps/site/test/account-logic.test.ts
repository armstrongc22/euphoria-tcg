/**
 * Manga platform accounts: pure logic (validation, auth-error copy, how the
 * reader's subscription state reads, the Premium CTA state machine).
 */
import { describe, expect, it } from "vitest";
import {
  RESET_CONFIRMATION,
  authErrorFromHash,
  checkoutErrorMessage,
  deferredSubscription,
  invoiceStatusLabel,
  isAlreadyRegisteredError,
  isObfuscatedExistingUser,
  isValidEmail,
  parseDisplayName,
  passwordError,
  readerHref,
  safeHttpsUrl,
  showTestModeHint,
  signInErrorMessage,
  signUpErrorMessage,
  subscribeStep,
  subscriptionView,
  updatePasswordErrorMessage,
  validatePasswordPair,
  withoutParams,
} from "../src/platform/account/accountLogic";
import type { Me } from "../src/platform/types";

const fmt = (iso: string | null): string => (iso ? iso.slice(0, 10) : "");

type Sub = NonNullable<Me["premium"]["subscription"]>;
const sub = (over: Partial<Sub> = {}): Sub => ({
  status: "active",
  currentPeriodEnd: "2026-12-26T00:00:00Z",
  cancelAtPeriodEnd: false,
  canceledAt: null,
  ...over,
});
const premium = (over: Partial<Me["premium"]> = {}): Me["premium"] => ({
  active: false,
  source: null,
  subscription: null,
  ...over,
});
const me = (over: Partial<Me> = {}): Me => ({
  user: { id: "u1", email: "reader@example.test" },
  emailVerified: true,
  admin: { isAdmin: false, aal: "aal1" },
  premium: premium(),
  billing: { checkoutEnabled: true, livemode: false, hasCustomer: false },
  ...over,
});

describe("password + profile validation", () => {
  it("requires at least 8 characters", () => {
    expect(passwordError("")).toMatch(/enter a password/i);
    expect(passwordError("short7!")).toMatch(/at least 8/);
    expect(passwordError("long enough")).toBeNull();
    expect(passwordError("        ")).toMatch(/only spaces/);
  });

  it("caps passwords at 72 bytes (bcrypt limit)", () => {
    expect(passwordError("a".repeat(72))).toBeNull();
    expect(passwordError("a".repeat(73))).toMatch(/at most 72/);
    // Multi-byte characters count by bytes, not code points.
    expect(passwordError("é".repeat(37))).toMatch(/at most 72/);
  });

  it("checks the confirmation field", () => {
    expect(validatePasswordPair("correct horse", "correct horse")).toEqual({});
    expect(validatePasswordPair("correct horse", "")).toEqual({ confirm: "Re-enter your password." });
    expect(validatePasswordPair("correct horse", "correct hors").confirm).toMatch(/don't match/);
    expect(validatePasswordPair("short", "short").password).toMatch(/at least 8/);
  });

  it("parses optional display names (blank → null, 1–40 chars, whitespace collapsed)", () => {
    expect(parseDisplayName("   ")).toEqual({ value: null, error: null });
    expect(parseDisplayName("  Kai   Storm ")).toEqual({ value: "Kai Storm", error: null });
    expect(parseDisplayName("x".repeat(40)).value).toBe("x".repeat(40));
    expect(parseDisplayName("x".repeat(41)).error).toMatch(/40 characters/);
  });

  it("validates emails", () => {
    expect(isValidEmail("reader@example.test")).toBe(true);
    expect(isValidEmail(" reader@example.test ")).toBe(true);
    expect(isValidEmail("reader@")).toBe(false);
    expect(isValidEmail("")).toBe(false);
  });
});

describe("auth error copy", () => {
  it("detects an already-registered email in both Supabase modes", () => {
    expect(isAlreadyRegisteredError({ code: "user_already_exists", message: "User already registered" })).toBe(true);
    expect(isAlreadyRegisteredError({ message: "User already registered" })).toBe(true);
    expect(isAlreadyRegisteredError({ code: "weak_password" })).toBe(false);
    expect(isAlreadyRegisteredError(null)).toBe(false);
    // Confirmations ON: an obfuscated user with no identities and no session.
    expect(isObfuscatedExistingUser({ identities: [] }, false)).toBe(true);
    expect(isObfuscatedExistingUser({ identities: [{}] }, false)).toBe(false);
    expect(isObfuscatedExistingUser({ identities: [] }, true)).toBe(false);
    expect(isObfuscatedExistingUser(null, false)).toBe(false);
  });

  it("maps sign-in failures to friendly messages", () => {
    expect(signInErrorMessage({ code: "invalid_credentials", status: 400 })).toMatch(/don't match/);
    expect(signInErrorMessage({ status: 429 })).toMatch(/wait a minute/);
    expect(signInErrorMessage({ code: "email_not_confirmed" })).toMatch(/confirm your email/i);
    expect(signInErrorMessage({ name: "AuthRetryableFetchError" })).toMatch(/connection/);
    expect(signInErrorMessage({ code: "something_new" })).toMatch(/couldn't sign you in/i);
  });

  it("maps sign-up and password-update failures", () => {
    expect(signUpErrorMessage({ code: "weak_password", message: "Password should contain a digit." })).toBe(
      "Password should contain a digit.",
    );
    expect(signUpErrorMessage({ code: "over_email_send_rate_limit", status: 429 })).toMatch(/wait a minute/);
    expect(updatePasswordErrorMessage({ code: "same_password" })).toMatch(/different/);
    expect(updatePasswordErrorMessage({ code: "reauthentication_needed" })).toMatch(/new reset link/);
  });

  it("reads Supabase redirect errors from the URL hash", () => {
    expect(authErrorFromHash("")).toBeNull();
    expect(authErrorFromHash("#access_token=abc&type=recovery")).toBeNull();
    expect(
      authErrorFromHash("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid"),
    ).toEqual({ code: "otp_expired", description: "Email link is invalid" });
  });

  it("password reset has ONE message (no account enumeration)", () => {
    expect(RESET_CONFIRMATION).toMatch(/^If an account exists for that email/);
  });
});

describe("subscriptionView", () => {
  it("not subscribed", () => {
    const v = subscriptionView(premium(), fmt);
    expect(v.kind).toBe("none");
    expect(v.canSubscribe).toBe(true);
  });

  it("active, trialing, ending", () => {
    const active = subscriptionView(premium({ active: true, source: "subscription", subscription: sub() }), fmt);
    expect(active).toMatchObject({ kind: "active", title: "Active", canSubscribe: false });
    expect(active.detail).toContain("2026-12-26");

    const trial = subscriptionView(
      premium({ active: true, source: "subscription", subscription: sub({ status: "trialing" }) }),
      fmt,
    );
    expect(trial.kind).toBe("trialing");

    const ending = subscriptionView(
      premium({ active: true, source: "subscription", subscription: sub({ cancelAtPeriodEnd: true }) }),
      fmt,
    );
    expect(ending.kind).toBe("ending");
    expect(ending.title).toBe("Ends on 2026-12-26");
    expect(ending.canSubscribe).toBe(false);
  });

  it("a billing-portal cancellation (cancel_at set, cancel_at_period_end false) reads as ending, not renewing", () => {
    // What Stripe sends on API 2026-11-18 when a reader cancels in the portal (found on staging, 2026-11-29).
    const portal = subscriptionView(
      premium({ active: true, source: "subscription", subscription: sub({ cancelAt: "2026-12-26T00:00:00Z" }) }),
      fmt,
    );
    expect(portal.kind).toBe("ending");
    expect(portal.title).toBe("Ends on 2026-12-26");
    expect(portal.detail).not.toMatch(/Renews/);

    // A scheduled end before the period end shows that earlier date.
    const early = subscriptionView(
      premium({ active: true, source: "subscription", subscription: sub({ cancelAt: "2026-12-10T00:00:00Z" }) }),
      fmt,
    );
    expect(early.title).toBe("Ends on 2026-12-10");

    // Older Workers send no cancelAt: unchanged behaviour.
    const renewing = subscriptionView(premium({ active: true, source: "subscription", subscription: sub() }), fmt);
    expect(renewing.kind).toBe("active");
  });

  it("past_due asks for a card update and blocks a second subscription", () => {
    const v = subscriptionView(
      premium({ active: true, source: "subscription", subscription: sub({ status: "past_due" }) }),
      fmt,
    );
    expect(v.kind).toBe("past_due");
    expect(v.title).toBe("Payment issue — update your card");
    expect(v.canSubscribe).toBe(false);
  });

  it("canceled allows subscribing again", () => {
    const v = subscriptionView(
      premium({ subscription: sub({ status: "canceled", canceledAt: "2026-11-01T00:00:00Z" }) }),
      fmt,
    );
    expect(v.kind).toBe("canceled");
    expect(v.detail).toContain("2026-12-26");
    expect(v.canSubscribe).toBe(true);
  });

  it("a complimentary grant wins over an old canceled subscription", () => {
    const v = subscriptionView(
      premium({ active: true, source: "grant", subscription: sub({ status: "canceled" }) }),
      fmt,
    );
    expect(v.kind).toBe("grant");
    expect(v.title).toBe("Complimentary access");
    expect(v.canSubscribe).toBe(false);
  });

  it("names each kind of grant and offers a follow-on subscription only for dated ones", () => {
    const dated = subscriptionView(
      premium({ active: true, source: "grant", grant: { kind: "substack_migration", endsAt: "2027-03-01T00:00:00Z" } }),
      fmt,
    );
    expect(dated.title).toBe("Carried over from Substack");
    expect(dated.detail).toMatch(/until 2027-03-01.*first payment is taken when this access ends/);
    expect(dated.canSubscribe).toBe(true);

    const founder = subscriptionView(
      premium({ active: true, source: "grant", grant: { kind: "founding_member", endsAt: null } }),
      fmt,
    );
    expect(founder.title).toBe("Founding member");
    expect(founder.canSubscribe).toBe(false);
  });

  it("incomplete checkouts can be retried", () => {
    const v = subscriptionView(premium({ subscription: sub({ status: "incomplete" }) }), fmt);
    expect(v.kind).toBe("incomplete");
    expect(v.canSubscribe).toBe(true);
  });
});

describe("subscribeStep (Premium CTA)", () => {
  const base = {
    settingsLoaded: true,
    premiumEnabled: true,
    authReady: true,
    signedIn: true,
    me: me(),
    meError: null,
    region: { available: true } as { available: boolean } | null | undefined,
  };

  it("waits for settings and the session", () => {
    expect(subscribeStep({ ...base, settingsLoaded: false })).toBe("loading");
    expect(subscribeStep({ ...base, authReady: false })).toBe("loading");
    // Signed in, /api/me not answered yet (no flash of "unavailable").
    expect(subscribeStep({ ...base, me: null })).toBe("loading");
  });

  it("premium disabled → disabled (Opening soon)", () => {
    expect(subscribeStep({ ...base, premiumEnabled: false })).toBe("disabled");
    expect(subscribeStep({ ...base, premiumEnabled: false, signedIn: false, me: null })).toBe("disabled");
    // The server's view (Stripe not configured) also counts.
    expect(subscribeStep({ ...base, me: me({ billing: { checkoutEnabled: false, livemode: false, hasCustomer: false } }) })).toBe(
      "disabled",
    );
  });

  it("signed out → signed_out; Worker missing → unavailable", () => {
    expect(subscribeStep({ ...base, signedIn: false, me: null })).toBe("signed_out");
    expect(subscribeStep({ ...base, me: null, meError: "The manga service isn't available right now." })).toBe(
      "unavailable",
    );
  });

  it("unverified → unverified; verified → ready; subscribed → active", () => {
    expect(subscribeStep({ ...base, me: me({ emailVerified: false }) })).toBe("unverified");
    expect(subscribeStep(base)).toBe("ready");
    expect(
      subscribeStep({ ...base, me: me({ premium: premium({ active: true, source: "subscription", subscription: sub() }) }) }),
    ).toBe("active");
    // Past-due outside grace: not entitled, but checkout would be refused (already_subscribed).
    expect(
      subscribeStep({ ...base, me: me({ premium: premium({ subscription: sub({ status: "past_due" }) }) }) }),
    ).toBe("active");
  });

  it("where Premium isn't sold: region_unavailable, for signed-in and signed-out visitors alike", () => {
    const away = { available: false };
    expect(subscribeStep({ ...base, region: away })).toBe("region_unavailable");
    expect(subscribeStep({ ...base, region: away, signedIn: false, me: null })).toBe("region_unavailable");
    // Existing Premium is never hidden, and "Opening soon" still wins while closed.
    expect(
      subscribeStep({ ...base, region: away, me: me({ premium: premium({ active: true, source: "subscription", subscription: sub() }) }) }),
    ).toBe("active");
    expect(subscribeStep({ ...base, region: away, premiumEnabled: false })).toBe("disabled");
    // Still asking: wait. Couldn't ask: don't block (checkout enforces it server-side).
    expect(subscribeStep({ ...base, region: undefined })).toBe("loading");
    expect(subscribeStep({ ...base, region: null })).toBe("ready");
  });
});

describe("misc helpers", () => {
  it("checkout error copy", () => {
    expect(checkoutErrorMessage("email_not_verified", "x")).toMatch(/verify your email/i);
    expect(checkoutErrorMessage("already_subscribed", "x")).toMatch(/already have an active subscription/);
    expect(checkoutErrorMessage("premium_disabled", "x")).toMatch(/aren't open yet/);
    expect(checkoutErrorMessage("already_premium", "x")).toMatch(/already have Premium/);
    expect(checkoutErrorMessage("checkout_unavailable", "x")).toMatch(/haven't been charged/);
    expect(checkoutErrorMessage("premium_unavailable_country", "Premium isn't available in your country yet.")).toMatch(/your country/);
    expect(checkoutErrorMessage("premium_unavailable_country", "")).toMatch(/Free chapters are open/);
    expect(checkoutErrorMessage("whatever", "fallback")).toBe("fallback");
  });

  it("test-mode hint only off the production domain", () => {
    expect(showTestModeHint(false, "localhost")).toBe(true);
    expect(showTestModeHint(false, "staging.pages.dev")).toBe(true);
    expect(showTestModeHint(false, "euphoriauniverse.com")).toBe(false);
    expect(showTestModeHint(false, "www.euphoriauniverse.com")).toBe(false);
    expect(showTestModeHint(true, "localhost")).toBe(false);
  });

  it("reader links carry ?page only past page 1", () => {
    expect(readerHref("chapter-1")).toBe("/manga/read/chapter-1");
    expect(readerHref("chapter-1", 1)).toBe("/manga/read/chapter-1");
    expect(readerHref("chapter-1", 12)).toBe("/manga/read/chapter-1?page=12");
  });

  it("only https URLs are used as external links", () => {
    expect(safeHttpsUrl("https://invoice.stripe.com/i/abc")).toBe("https://invoice.stripe.com/i/abc");
    expect(safeHttpsUrl("http://example.test")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
  });

  it("strips one-shot params", () => {
    const next = withoutParams(new URLSearchParams("checkout=success&session_id=cs_1&tab=x"), ["checkout", "session_id"]);
    expect(next.toString()).toBe("tab=x");
  });

  it("invoice status labels", () => {
    expect(invoiceStatusLabel("paid")).toBe("Paid");
    expect(invoiceStatusLabel("open")).toBe("Due");
    expect(invoiceStatusLabel(null)).toBe("");
  });
});

describe("deferredSubscription (subscribe now, pay when a grant ends)", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const granted = (endsAt: string | null, over: Partial<Me["premium"]> = {}) =>
    me({ premium: premium({ active: true, source: "grant", grant: { kind: "gift", endsAt }, ...over }) });

  it("defers the first payment to the end of a dated grant", () => {
    expect(deferredSubscription(granted("2027-03-01T00:00:00Z"), true, now)).toEqual({ startsAt: "2027-03-01T00:00:00Z" });
  });

  it("charges today inside Stripe's 48-hour minimum", () => {
    expect(deferredSubscription(granted("2026-12-02T12:00:00Z"), true, now)).toEqual({ startsAt: null });
  });

  it("offers nothing for open-ended grants, live subscriptions, unverified readers or closed checkout", () => {
    expect(deferredSubscription(granted(null), true, now)).toBeNull();
    expect(deferredSubscription(granted("2027-03-01T00:00:00Z", { subscription: sub() }), true, now)).toBeNull();
    expect(deferredSubscription({ ...granted("2027-03-01T00:00:00Z"), emailVerified: false }, true, now)).toBeNull();
    expect(deferredSubscription(granted("2027-03-01T00:00:00Z"), false, now)).toBeNull();
    const closed = { ...granted("2027-03-01T00:00:00Z"), billing: { checkoutEnabled: false, livemode: false, hasCustomer: false } };
    expect(deferredSubscription(closed, true, now)).toBeNull();
    // A canceled old subscription doesn't block a new one.
    expect(deferredSubscription(granted("2027-03-01T00:00:00Z", { subscription: sub({ status: "canceled" }) }), true, now))
      .toEqual({ startsAt: "2027-03-01T00:00:00Z" });
  });
});
