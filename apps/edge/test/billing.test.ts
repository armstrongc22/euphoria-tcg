// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";
import { beforeEach, describe, expect, it } from "vitest";
import { CHECKOUT_INTEGRATION_ID, StripeBillingProvider, buildCheckoutParams } from "../src/billing/provider";
import { invoiceToRow, processWebhook, subscriptionToRow } from "../src/billing/sync";
import { MIN_SIGNING_KEY_LENGTH, entitlementLivemode, loadConfig } from "../src/config";
import { runScheduled } from "../src/cron";
import { USER, fakeEmails, fakeSubscription, harness, tok, type Harness } from "./fakes";

const verify = (h: Harness, user = USER) =>
  h.repo.accounts.set(user, { user_id: user, email_verified_at: "2026-11-30T00:00:00Z", verified_email: `${user.slice(0, 4)}@example.com` });

describe("configuration keeps test and live apart", () => {
  it("rejects a test key in live mode and vice versa", () => {
    expect(loadConfig({ ENVIRONMENT: "development", STRIPE_MODE: "live", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" }).stripe).toBeNull();
    expect(loadConfig({ ENVIRONMENT: "development", STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_live_1", STRIPE_PRICE_ID: "price_1" }).stripe).toBeNull();
    expect(loadConfig({ ENVIRONMENT: "development", STRIPE_MODE: "live", STRIPE_SECRET_KEY: "sk_live_1", STRIPE_PRICE_ID: "price_1", STRIPE_TAX_MODE: "managed_payments" }).stripe?.livemode).toBe(true);
    expect(loadConfig({ ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" }).stripe?.livemode).toBe(false);
  });

  it("accepts an optional yearly price, which must be a different price_ id", () => {
    const env = { ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" };
    expect(loadConfig(env).stripe?.yearlyPriceId).toBeNull();
    expect(loadConfig({ ...env, STRIPE_PRICE_ID_YEARLY: "price_2" }).stripe?.yearlyPriceId).toBe("price_2");
    expect(loadConfig({ ...env, STRIPE_PRICE_ID_YEARLY: "prod_2" }).stripe).toBeNull();
    expect(loadConfig({ ...env, STRIPE_PRICE_ID_YEARLY: "price_1" }).stripe).toBeNull();
  });

  it("live payments need an explicit tax mode: none is never assumed", () => {
    const live = { STRIPE_MODE: "live", STRIPE_SECRET_KEY: "rk_live_1", STRIPE_PRICE_ID: "price_1" };
    expect(loadConfig(live).stripeProblem).toMatch(/STRIPE_TAX_MODE must be set explicitly/);
    expect(loadConfig({ ENVIRONMENT: "development", ...live, STRIPE_TAX_MODE: "managed_payments" }).stripe?.taxMode).toBe("managed_payments");
    // Test mode keeps its harmless default.
    expect(loadConfig({ ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" }).stripe?.taxMode).toBe("none");
  });

  it("promotion codes are off unless switched on, and the switch is validated", () => {
    const base = { ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" };
    expect(loadConfig(base).stripe?.promotionCodes).toBe(false);
    expect(loadConfig({ ...base, STRIPE_PROMOTION_CODES: "on" }).stripe?.promotionCodes).toBe(true);
    expect(loadConfig({ ...base, STRIPE_PROMOTION_CODES: "yes" }).stripeProblem).toMatch(/STRIPE_PROMOTION_CODES/);
  });

  it("fails closed: a missing or mistyped ENVIRONMENT is production, which takes live payments only", () => {
    const testKey = { STRIPE_SECRET_KEY: "rk_test_1", STRIPE_PRICE_ID: "price_1", STRIPE_TAX_MODE: "managed_payments" };
    for (const ENVIRONMENT of [undefined, "", "prod", "Production", "production"]) {
      const cfg = loadConfig({ ENVIRONMENT, ...testKey });
      expect(cfg.environment).toBe("production");
      expect(cfg.stripe).toBeNull();
      expect(cfg.stripeProblem).toMatch(/live payments only/);
      expect(loadConfig({ ENVIRONMENT, ...testKey, STRIPE_MODE: "test" }).stripe).toBeNull();
    }
    expect(loadConfig({ ENVIRONMENT: "staging", ...testKey }).stripe?.livemode).toBe(false);
    expect(loadConfig({ ...testKey, STRIPE_MODE: "live", STRIPE_SECRET_KEY: "rk_live_1" }).stripe?.livemode).toBe(true);
  });

  it("without Stripe, production counts only live entitlement rows", () => {
    expect(entitlementLivemode(loadConfig({}))).toBe(true);
    expect(entitlementLivemode(loadConfig({ ENVIRONMENT: "staging" }))).toBe(false);
    expect(entitlementLivemode(loadConfig({ ENVIRONMENT: "development" }))).toBe(false);
  });

  it("the log mailer and short media keys are development-only", () => {
    expect(loadConfig({ ENVIRONMENT: "development", EMAIL_PROVIDER: "log" }).email?.provider).toBe("log");
    expect(loadConfig({ ENVIRONMENT: "development" }).email?.provider).toBe("log");
    for (const ENVIRONMENT of ["staging", "production", undefined]) {
      expect(loadConfig({ ENVIRONMENT, EMAIL_PROVIDER: "log" }).email).toBeNull();
      expect(loadConfig({ ENVIRONMENT }).email).toBeNull();
      expect(loadConfig({ ENVIRONMENT, EMAIL_PROVIDER: "resend", EMAIL_FROM: "a <a@x.test>", RESEND_API_KEY: "re_1" }).email?.provider)
        .toBe("resend");
      expect(loadConfig({ ENVIRONMENT, MEDIA_SIGNING_KEY: "short" }).mediaSigningKey).toBeNull();
      expect(loadConfig({ ENVIRONMENT, MEDIA_SIGNING_KEY: "k".repeat(MIN_SIGNING_KEY_LENGTH) }).mediaSigningKey).not.toBeNull();
    }
    expect(loadConfig({ ENVIRONMENT: "development", MEDIA_SIGNING_KEY: "short" }).mediaSigningKey).toBe("short");
  });

  it("is unconfigured (not half-working) when pieces are missing", async () => {
    const h = harness({ STRIPE_SECRET_KEY: "" });
    verify(h);
    const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(res.status).toBe(503);
  });
});

describe("checkout parameters per tax mode", () => {
  const req = { customerId: "cus_1", userId: USER, priceId: "price_chosen", successUrl: "s", cancelUrl: "c" };
  const base = loadConfig({ ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_1", STRIPE_PRICE_ID: "price_1" }).stripe!;

  it("always links the session and subscription to our user", () => {
    const p = buildCheckoutParams(base, req);
    expect(p).toMatchObject({
      mode: "subscription", customer: "cus_1", client_reference_id: USER,
      subscription_data: { metadata: { user_id: USER } }, line_items: [{ price: "price_chosen", quantity: 1 }],
    });
    expect(p.automatic_tax).toBeUndefined();
    expect(p).not.toHaveProperty("payment_method_types");
  });

  it("tags every session with the integration identifier (a stable label plus 8 letters)", () => {
    expect(CHECKOUT_INTEGRATION_ID).toMatch(/^euphoria_premium_hosted_[a-z]{8}$/);
    for (const taxMode of ["none", "stripe_tax", "managed_payments"] as const) {
      expect(buildCheckoutParams({ ...base, taxMode }, req).integration_identifier).toBe(CHECKOUT_INTEGRATION_ID);
    }
  });

  it("the sandbox key check sends the Worker's integration id at the Worker's API version", () => {
    // scripts/stripe-check-key.mjs replays the Worker's checkout request against the real sandbox, so it has to
    // stay in step. The SDK's pinned version must be dahlia or later: integration_identifier doesn't exist before.
    const script = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/stripe-check-key.mjs"), "utf8");
    const sdkVersion = (Stripe as unknown as { API_VERSION: string }).API_VERSION;
    expect(script).toContain(`const CHECKOUT_INTEGRATION_ID = "${CHECKOUT_INTEGRATION_ID}";`);
    expect(script).toContain(`const STRIPE_VERSION = "${sdkVersion}";`);
    expect(sdkVersion >= "2026-03-25").toBe(true);
  });

  it("managed payments sets the flag and omits parameters Stripe forbids with it", () => {
    const p = buildCheckoutParams({ ...base, taxMode: "managed_payments" }, req);
    expect(p.managed_payments).toEqual({ enabled: true });
    // Stripe's full "remove unsupported parameters" list for subscriptions
    // (docs.stripe.com/payments/managed-payments/update-checkout, read 2026-11-29).
    for (const k of ["adaptive_pricing", "automatic_tax", "tax_id_collection", "payment_method_configuration",
      "payment_method_types", "customer_update", "shipping_address_collection", "shipping_options", "invoice_creation"]) {
      expect(p).not.toHaveProperty(k);
    }
    for (const k of ["default_tax_rates", "application_fee_percent", "on_behalf_of", "transfer_data", "invoice_settings"]) {
      expect(p.subscription_data ?? {}).not.toHaveProperty(k);
    }
  });

  it("offers the promotion-code field only when switched on", () => {
    expect(buildCheckoutParams(base, req)).not.toHaveProperty("allow_promotion_codes");
    expect(buildCheckoutParams({ ...base, promotionCodes: true }, req).allow_promotion_codes).toBe(true);
    expect(buildCheckoutParams({ ...base, promotionCodes: true, taxMode: "managed_payments" }, req).allow_promotion_codes)
      .toBe(true);
  });

  it("starts billing later only when asked (trial_end), keeping our metadata", () => {
    expect(buildCheckoutParams(base, req).subscription_data).toEqual({ metadata: { user_id: USER } });
    expect(buildCheckoutParams(base, { ...req, trialEnd: 1_900_000_000 }).subscription_data)
      .toEqual({ metadata: { user_id: USER }, trial_end: 1_900_000_000 });
  });

  it("stripe_tax enables automatic tax with address collection", () => {
    const p = buildCheckoutParams({ ...base, taxMode: "stripe_tax" }, req);
    expect(p.automatic_tax).toEqual({ enabled: true });
    expect(p.billing_address_collection).toBe("required");
  });
});

describe("POST /api/billing/checkout preconditions", () => {
  let h: Harness;
  beforeEach(() => { h = harness(); });

  it("requires sign-in", async () => {
    expect((await h.call("POST", "/api/billing/checkout")).status).toBe(401);
  });

  it("is refused while premium is switched off (server-side, not just hidden)", async () => {
    verify(h);
    h.repo.settings.set("premium_enabled", false);
    const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "premium_disabled" });
  });

  it("requires a verified email that matches the current account email", async () => {
    let res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(await res.json()).toMatchObject({ error: "email_not_verified" });
    h.repo.accounts.set(USER, { user_id: USER, email_verified_at: "2026-11-30T00:00:00Z", verified_email: "old@example.com" });
    res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(await res.json()).toMatchObject({ error: "email_not_verified" });
  });

  it("blocks a second subscription while one is active or past due", async () => {
    verify(h);
    h.repo.subscriptions.set("sub_1", subscriptionToRow(fakeSubscription({ status: "past_due" }), USER, new Date().toISOString()));
    const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(res.status).toBe(409);
  });

  it("creates one customer, reuses it, and returns Stripe's hosted URL", async () => {
    verify(h);
    const a = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(await a.json()).toEqual({ url: "https://checkout.stripe.test/cs_1", billingStartsAt: null });
    await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    expect(h.billing.customersCreated).toBe(1);
    expect(h.billing.sessions[0]).toMatchObject({
      customerId: "cus_1", userId: USER,
      successUrl: "https://euphoria.test/account?checkout=success&session_id={CHECKOUT_SESSION_ID}",
    });
    expect(h.repo.analytics.some((e) => e.event === "checkout_start")).toBe(true);
  });

  it("charges the monthly price by default and the yearly one when asked", async () => {
    h = harness({ STRIPE_PRICE_ID_YEARLY: "price_456" });
    verify(h);
    await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
    await h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "monthly" } });
    await h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "yearly" } });
    expect(h.billing.sessions.map((s) => s.priceId)).toEqual(["price_123", "price_123", "price_456"]);
  });

  it("refuses the yearly plan until its price is configured, and unknown plans", async () => {
    verify(h);
    let res = await h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "yearly" } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "plan_unavailable" });
    res = await h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "weekly" } });
    expect(await res.json()).toMatchObject({ error: "invalid_plan" });
    expect(h.billing.sessions).toHaveLength(0);
  });

  it("tells the site which plans are on sale", async () => {
    const monthly: any = await (await h.call("GET", "/api/me", { token: tok(USER) })).json();
    expect(monthly.billing.plans).toEqual(["monthly"]);
    const both = harness({ STRIPE_PRICE_ID_YEARLY: "price_456" });
    const me: any = await (await both.call("GET", "/api/me", { token: tok(USER) })).json();
    expect(me.billing.plans).toEqual(["monthly", "yearly"]);
  });

  describe("readers who already have Premium outside Stripe", () => {
    const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);

    it("never sells Premium to someone whose grant has no end", async () => {
      verify(h);
      h.repo.grants.set(USER, { kind: "founding_member", ends_at: null });
      const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "already_premium" });
      expect(h.billing.sessions).toHaveLength(0);
    });

    it("starts billing when a dated grant ends, so migrated or gifted time isn't paid twice", async () => {
      verify(h); // harness clock: 2026-12-01T12:00:00Z
      h.repo.grants.set(USER, { kind: "substack_migration", ends_at: "2027-03-01T00:00:00Z" });
      const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "monthly" } });
      expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/cs_1", billingStartsAt: "2027-03-01T00:00:00.000Z" });
      expect(h.billing.sessions[0]?.trialEnd).toBe(at("2027-03-01T00:00:00Z"));
    });

    it("charges today when the grant ends within 48 hours (Stripe's minimum), and refuses beyond two years", async () => {
      verify(h);
      h.repo.grants.set(USER, { kind: "gift", ends_at: "2026-12-02T12:00:00Z" });
      await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
      expect(h.billing.sessions[0]?.trialEnd).toBeNull();

      h.repo.grants.set(USER, { kind: "gift", ends_at: "2029-01-01T00:00:00Z" });
      const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
      expect(res.status).toBe(409);
      expect(h.billing.sessions).toHaveLength(1);
    });

    it("/api/me reports the grant alongside any subscription", async () => {
      h.repo.grants.set(USER, { kind: "gift", ends_at: "2027-03-01T00:00:00Z" });
      const me: any = await (await h.call("GET", "/api/me", { token: tok(USER) })).json();
      expect(me.premium.grant).toEqual({ kind: "gift", endsAt: "2027-03-01T00:00:00Z" });
    });
  });

  it("when Stripe refuses (e.g. Managed Payments not approved) the reader gets a 503 and nothing is retried another way", async () => {
    h = harness({ STRIPE_TAX_MODE: "managed_payments" });
    verify(h);
    h.billing.checkoutError = Object.assign(new Error("Managed Payments is not enabled on this account."), {
      type: "StripeInvalidRequestError", code: "managed_payments_not_enabled",
    });
    const errors: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };
    try {
      const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "checkout_unavailable" });
    } finally {
      console.error = original;
    }
    expect(h.billing.sessions).toHaveLength(1); // exactly one attempt…
    expect(h.deps.cfg.stripe?.taxMode).toBe("managed_payments"); // …in the configured mode
    expect(errors.join("\n")).toMatch(/tax mode managed_payments.*managed_payments_not_enabled/);
    expect(h.repo.analytics.some((e) => e.event === "checkout_start")).toBe(false);
  });

  it("accounts without an email cannot start checkout", async () => {
    fakeEmails.set(USER, null);
    try {
      const res = await h.call("POST", "/api/billing/checkout", { token: tok(USER) });
      expect(await res.json()).toMatchObject({ error: "email_required" });
    } finally {
      fakeEmails.delete(USER);
    }
  });
});

describe("billing portal + sync", () => {
  it("portal needs an existing billing account", async () => {
    const h = harness();
    expect((await h.call("POST", "/api/billing/portal", { token: tok(USER) })).status).toBe(404);
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_9" });
    expect(await (await h.call("POST", "/api/billing/portal", { token: tok(USER) })).json())
      .toEqual({ url: "https://billing.stripe.test/cus_9" });
  });

  it("sync pulls the customer's subscriptions from Stripe", async () => {
    const h = harness();
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    h.billing.subs.set("sub_1", fakeSubscription());
    const res = await h.call("POST", "/api/billing/sync", { token: tok(USER) });
    expect(await res.json()).toMatchObject({ synced: true });
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("active");
  });
});

describe("Stripe object mapping (API 2026-11-18.endive shapes)", () => {
  it("reads billing periods and price from the subscription item", () => {
    const row = subscriptionToRow(fakeSubscription(), USER, "2026-12-01T00:00:00.000Z");
    expect(row).toMatchObject({
      stripe_subscription_id: "sub_1", user_id: USER, stripe_customer_id: "cus_1", status: "active",
      price_id: "price_1", product_id: "prod_1", unit_amount: 499, currency: "usd",
      billing_interval: "month", interval_count: 1,
    });
    expect(row.current_period_end).not.toBeNull();
  });

  it("finds an invoice's subscription under parent.subscription_details and sums taxes", () => {
    const inv = {
      id: "in_1", customer: "cus_1", livemode: false, status: "paid", billing_reason: "subscription_cycle",
      currency: "usd", amount_due: 499, amount_paid: 499, total: 499, total_taxes: [{ amount: 30 }, { amount: 5 }],
      period_start: 1, period_end: 2, status_transitions: { paid_at: 1_765_000_000 }, hosted_invoice_url: null, created: 1,
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } },
    } as unknown as Stripe.Invoice;
    expect(invoiceToRow(inv, USER)).toMatchObject({ stripe_subscription_id: "sub_1", tax: 35, amount_paid: 499 });
  });
});

describe("webhook pipeline", () => {
  let h: Harness;
  const deps = () => ({ repo: h.repo, billing: h.billing, now: h.deps.now });
  const event = (type: string, object: Record<string, unknown>, over: Partial<Stripe.Event> = {}) =>
    ({ id: `evt_${type}`, type, livemode: false, created: 1, data: { object }, ...over }) as unknown as Stripe.Event;

  beforeEach(() => { h = harness(); });

  it("rejects missing or invalid signatures before doing anything", async () => {
    h.billing.nextEvent = event("customer.subscription.updated", { id: "sub_1" });
    expect((await processWebhook(deps(), "{}", null)).status).toBe(400);
    expect((await processWebhook(deps(), "{}", "forged")).status).toBe(400);
    expect(h.repo.events.size).toBe(0);
  });

  it("ignores events from the other Stripe mode", async () => {
    h.billing.nextEvent = event("customer.subscription.updated", { id: "sub_1" }, { livemode: true });
    const out = await processWebhook(deps(), "{}", "valid");
    expect(out).toEqual({ status: 200, body: { received: true, ignored: "mode_mismatch" } });
    expect(h.repo.subscriptions.size).toBe(0);
  });

  it("checkout completion grants the subscription; duplicates are no-ops", async () => {
    // As POST /api/billing/checkout leaves it: customer mapped, user id on the subscription.
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    h.billing.subs.set("sub_1", fakeSubscription({ metadata: { user_id: USER } }));
    h.billing.nextEvent = event("checkout.session.completed", {
      id: "cs_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", client_reference_id: USER, metadata: {},
      payment_status: "paid",
    });
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    expect(h.repo.customers).toContainEqual({ user_id: USER, livemode: false, customer: "cus_1" });
    expect(h.repo.subscriptions.get("sub_1")?.user_id).toBe(USER);
    expect(h.repo.analytics.some((e) => e.event === "subscribe_success")).toBe(true);

    h.repo.subscriptions.clear();
    const again = await processWebhook(deps(), "{}", "valid");
    expect(again.body).toMatchObject({ duplicate: true });
    expect(h.repo.subscriptions.size).toBe(0); // not re-applied
  });

  it("a delayed payment links and syncs at once but counts as a sale only when it succeeds", async () => {
    const session = {
      id: "cs_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", client_reference_id: USER,
      payment_status: "unpaid",
    };
    // Mapping lost (e.g. restored database): the subscription's own metadata relinks it.
    h.billing.subs.set("sub_1", fakeSubscription({ status: "incomplete", metadata: { user_id: USER } }));
    h.billing.nextEvent = event("checkout.session.completed", session);
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    expect(h.repo.customers).toContainEqual({ user_id: USER, livemode: false, customer: "cus_1" });
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("incomplete");
    expect(h.repo.analytics.some((e) => e.event === "subscribe_success")).toBe(false);

    h.billing.subs.set("sub_1", fakeSubscription({ status: "incomplete_expired" }));
    h.billing.nextEvent = event("checkout.session.async_payment_failed", session);
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("incomplete_expired");
    expect(h.repo.analytics.some((e) => e.event === "subscribe_success")).toBe(false);

    h.billing.subs.set("sub_1", fakeSubscription({ status: "active" }));
    h.billing.nextEvent = event("checkout.session.async_payment_succeeded", { ...session, payment_status: "paid" });
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("active");
    expect(h.repo.analytics.filter((e) => e.event === "subscribe_success")).toHaveLength(1);
  });

  it("never links an account from a session's client_reference_id alone (a Payment Link URL can set it)", async () => {
    const VICTIM = "99999999-9999-4999-8999-999999999999";
    h.billing.subs.set("sub_1", fakeSubscription({ customer: "cus_x" }));
    h.billing.nextEvent = event("checkout.session.completed", {
      id: "cs_x", mode: "subscription", customer: "cus_x", subscription: "sub_1", client_reference_id: VICTIM,
      payment_status: "paid",
    });
    const out = await processWebhook(deps(), "{}", "valid");
    expect(out.status).toBe(500); // recorded as failed for a person to look at
    expect(h.repo.customers.some((c) => c.customer === "cus_x")).toBe(false);
    expect([...h.repo.subscriptions.values()].some((r) => r.user_id === VICTIM)).toBe(false);
  });

  it("refuses a checkout that names a different user than the customer's owner", async () => {
    h.repo.customers.push({ user_id: "99999999-9999-4999-8999-999999999999", livemode: false, customer: "cus_1" });
    h.billing.subs.set("sub_1", fakeSubscription());
    h.billing.nextEvent = event("checkout.session.completed", {
      id: "cs_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", client_reference_id: USER,
    });
    const out = await processWebhook(deps(), "{}", "valid");
    expect(out.status).toBe(500);
    expect(h.repo.events.get("evt_checkout.session.completed")?.error).toMatch(/belongs to another user/);
  });

  it("always applies Stripe's CURRENT state, so out-of-order events converge", async () => {
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    // Stripe now says canceled; a stale "updated: active" event arrives late.
    h.billing.subs.set("sub_1", fakeSubscription({ status: "canceled", canceled_at: 1_764_000_000 }));
    h.billing.nextEvent = event("customer.subscription.updated", { id: "sub_1", status: "active" }, { id: "evt_late" });
    await processWebhook(deps(), "{}", "valid");
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("canceled");
  });

  it("a failure is recorded and retried successfully on redelivery", async () => {
    h.billing.nextEvent = event("customer.subscription.created", { id: "sub_404" }, { id: "evt_retry" });
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(500);
    h.billing.subs.set("sub_404", fakeSubscription({ id: "sub_404", metadata: { user_id: USER } }));
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    expect(h.repo.subscriptions.get("sub_404")?.user_id).toBe(USER);
    expect(h.repo.events.get("evt_retry")).toMatchObject({ processed: true, attempts: 2, error: null });
  });

  it("records invoices, refunds and disputes against the right user", async () => {
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    h.billing.subs.set("sub_1", fakeSubscription());
    h.billing.invoices.set("in_1", {
      id: "in_1", customer: "cus_1", livemode: false, status: "paid", currency: "usd", amount_due: 499,
      amount_paid: 499, total: 499, total_taxes: [], created: 1, status_transitions: { paid_at: 2 },
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } },
    } as unknown as Stripe.Invoice);
    h.billing.charges.set("ch_1", { id: "ch_1", customer: "cus_1" } as unknown as Stripe.Charge);

    h.billing.nextEvent = event("invoice.paid", { id: "in_1" });
    await processWebhook(deps(), "{}", "valid");
    expect(h.repo.invoices.get("in_1")).toMatchObject({ user_id: USER, amount_paid: 499 });
    expect(h.repo.subscriptions.has("sub_1")).toBe(true);

    h.billing.nextEvent = event("refund.created", { id: "re_1", amount: 499, currency: "usd", status: "succeeded", reason: null, created: 3, charge: "ch_1" });
    await processWebhook(deps(), "{}", "valid");
    expect(h.repo.refunds.get("re_1")).toMatchObject({ user_id: USER, amount: 499 });

    h.billing.nextEvent = event("charge.dispute.created", { id: "dp_1", amount: 499, currency: "usd", status: "needs_response", reason: "fraudulent", created: 4, charge: "ch_1" });
    await processWebhook(deps(), "{}", "valid");
    expect(h.repo.disputes.get("dp_1")).toMatchObject({ user_id: USER, reason: "fraudulent" });
  });

  it("HTTP route wires the raw body and signature header", async () => {
    h.billing.nextEvent = event("ping.unknown", { id: "x" });
    const res = await h.call("POST", "/api/stripe/webhook", { raw: "{}", headers: { "stripe-signature": "valid" } });
    expect(res.status).toBe(200);
  });
});

describe("real Stripe signature verification (no network)", () => {
  it("accepts Stripe-signed payloads and rejects tampering and stale timestamps", async () => {
    const cfg = loadConfig({ ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_x", STRIPE_PRICE_ID: "price_1", STRIPE_WEBHOOK_SECRET: "whsec_unit" }).stripe!;
    const provider = new StripeBillingProvider(cfg);
    const stripe = new Stripe("sk_test_x");
    const payload = JSON.stringify({ id: "evt_sig", object: "event", type: "customer.subscription.updated", livemode: false, created: 1, data: { object: { id: "sub_1" } } });
    const header = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: "whsec_unit" });
    expect((await provider.constructEvent(payload, header)).id).toBe("evt_sig");
    await expect(provider.constructEvent(payload.replace("sub_1", "sub_2"), header)).rejects.toThrow();
    const old = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: "whsec_unit", timestamp: Math.floor(Date.now() / 1000) - 3600 });
    await expect(provider.constructEvent(payload, old)).rejects.toThrow();
    const wrongSecret = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: "whsec_other" });
    await expect(provider.constructEvent(payload, wrongSecret)).rejects.toThrow();
  });
});

describe("nightly reconciliation", () => {
  it("re-syncs stale subscriptions from Stripe", async () => {
    const h = harness();
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    h.repo.subscriptions.set("sub_1", { ...subscriptionToRow(fakeSubscription(), USER, "2026-11-01T00:00:00Z") });
    h.billing.subs.set("sub_1", fakeSubscription({ status: "past_due" }));
    const report = await runScheduled(h.deps);
    expect(report).toMatchObject({ reconciled: 1, failed: 0, tokensPurged: true });
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("past_due");
  });
});
