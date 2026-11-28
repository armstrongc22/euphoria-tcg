// @vitest-environment node
import type Stripe from "stripe";
import { beforeEach, describe, expect, it } from "vitest";
import {
  STRIPE_RESTRICTED_COUNTRIES,
  STRIPE_TAX_COUNTRIES,
  paidCountryStatus,
  parseCountryPolicy,
} from "../src/billing/regions";
import { processWebhook } from "../src/billing/sync";
import { USER, fakeSubscription, harness, tok, type Harness } from "./fakes";

const verify = (h: Harness) =>
  h.repo.accounts.set(USER, { user_id: USER, email_verified_at: "2026-11-30T00:00:00Z", verified_email: `${USER.slice(0, 4)}@example.com` });

describe("premium_countries policy", () => {
  it("defaults to the Stripe-taxed countries when missing or malformed", () => {
    for (const v of [null, undefined, "all", 5, {}, { mode: "nope" }, { mode: "list" }]) {
      expect(parseCountryPolicy(v)).toEqual({ mode: "stripe_tax" });
    }
    expect(parseCountryPolicy({ mode: "all" })).toEqual({ mode: "all" });
    expect(parseCountryPolicy({ mode: "list", countries: [" us", "CA", "ca", "USA", 7, "x"] }))
      .toEqual({ mode: "list", countries: ["CA", "US"] });
  });

  it("the built-in lists match Stripe's pages as read on 2026-11-28", () => {
    expect(STRIPE_TAX_COUNTRIES.size).toBe(82);
    for (const c of ["US", "CA", "GB", "DE", "FR", "JP", "IN", "AU", "MX", "KR", "SG", "ZA", "ID", "PH"]) {
      expect(STRIPE_TAX_COUNTRIES.has(c)).toBe(true);
    }
    // Sold by Managed Payments, but the tax would be EUPHORIA's (docs/premium-country-coverage.md).
    for (const c of ["BR", "PK", "BD", "AR", "CO", "AE"]) expect(STRIPE_TAX_COUNTRIES.has(c)).toBe(false);
    for (const c of STRIPE_RESTRICTED_COUNTRIES) expect(STRIPE_TAX_COUNTRIES.has(c)).toBe(false);
  });

  it("decides by country, never selling where Stripe refuses", () => {
    const tax = parseCountryPolicy(null);
    expect(paidCountryStatus(tax, "US")).toEqual({ country: "US", available: true, reason: null });
    expect(paidCountryStatus(tax, "BR")).toEqual({ country: "BR", available: false, reason: "not_offered" });
    expect(paidCountryStatus(tax, "RU")).toEqual({ country: "RU", available: false, reason: "restricted" });
    expect(paidCountryStatus({ mode: "all" }, "RU").reason).toBe("restricted");
    expect(paidCountryStatus({ mode: "all" }, "BR").available).toBe(true);
    expect(paidCountryStatus({ mode: "list", countries: ["CA"] }, "US").reason).toBe("not_offered");
    // Unknown (XX), Tor (T1) or absent: only "all" sells.
    for (const c of [null, "XX", "T1", "usa"]) {
      expect(paidCountryStatus(tax, c)).toEqual({ country: null, available: false, reason: "unknown_country" });
      expect(paidCountryStatus({ mode: "all" }, c).available).toBe(true);
    }
  });
});

describe("the checkout gate and the public availability check", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    verify(h);
  });
  const start = (country: string | null) =>
    h.call("POST", "/api/billing/checkout", { token: tok(USER), body: { plan: "monthly" }, country });

  it("refuses checkout outside the allowed countries, before any Stripe call", async () => {
    const res = await start("BR");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "premium_unavailable_country", message: expect.stringMatching(/Free chapters/) });
    expect(await (await start(null)).json()).toMatchObject({ error: "premium_unavailable_country" });
    expect(h.billing.customersCreated).toBe(0);
    expect(h.billing.sessions).toHaveLength(0);

    expect((await start("US")).status).toBe(200);
    expect(h.billing.sessions).toHaveLength(1);
  });

  it("follows the admin's setting", async () => {
    h.repo.settings.set("premium_countries", { mode: "list", countries: ["BR"] });
    expect((await start("US")).status).toBe(403);
    expect((await start("BR")).status).toBe(200);
    h.repo.settings.set("premium_countries", { mode: "all" });
    expect((await start(null)).status).toBe(200); // "all": even an unknown country may buy
  });

  it("tells any visitor whether Premium can be bought from where they are, uncached", async () => {
    const res = await h.call("GET", "/api/premium/availability", { country: "DE" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(await res.json()).toEqual({ enabled: true, country: "DE", available: true, reason: null, message: null });
    expect(await (await h.call("GET", "/api/premium/availability", { country: "PK" })).json())
      .toMatchObject({ country: "PK", available: false, reason: "not_offered" });
    h.repo.settings.set("premium_enabled", false);
    expect(await (await h.call("GET", "/api/premium/availability", { country: "US" })).json())
      .toMatchObject({ enabled: false, available: true });
  });
});

describe("billing-country review on paid invoices", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.repo.customers.push({ user_id: USER, livemode: false, customer: "cus_1" });
    h.billing.subs.set("sub_1", fakeSubscription());
  });
  const deps = () => ({ repo: h.repo, billing: h.billing, now: h.deps.now });
  const pay = async (id: string, country: string | null, amountPaid = 499) => {
    h.billing.invoices.set(id, {
      id, customer: "cus_1", livemode: false, status: "paid", currency: "usd", amount_due: amountPaid,
      amount_paid: amountPaid, total: amountPaid, total_taxes: [], created: 1, status_transitions: { paid_at: 2 },
      customer_address: country ? { country } : null,
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } },
    } as unknown as Stripe.Invoice);
    h.billing.nextEvent = { id: `evt_${id}`, type: "invoice.paid", livemode: false, created: 1, data: { object: { id } } } as unknown as Stripe.Event;
    expect((await processWebhook(deps(), "{}", "valid")).status).toBe(200);
    return h.repo.invoices.get(id)!;
  };

  it("records the billing country, and flags (never refunds) one outside the policy", async () => {
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (...a: unknown[]) => { warned.push(a.join(" ")); };
    try {
      expect(await pay("in_us", "US")).toMatchObject({ billing_country: "US", review_reason: null });
      expect(await pay("in_br", "BR")).toMatchObject({ billing_country: "BR", review_reason: "billing_country_not_offered" });
      expect(await pay("in_free", "BR", 0)).toMatchObject({ billing_country: "BR", review_reason: null });
      expect(await pay("in_none", null)).toMatchObject({ billing_country: null, review_reason: null });
    } finally {
      console.warn = warn;
    }
    expect(warned).toEqual([
      "Invoice in_br: billing country BR is outside premium_countries; flagged for review.",
    ]);
    // The subscription itself is untouched: access continues until a person decides.
    expect(h.repo.subscriptions.get("sub_1")?.status).toBe("active");
  });
});
