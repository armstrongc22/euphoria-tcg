import type Stripe from "stripe";
import { beforeEach, describe, expect, it } from "vitest";
import { checkCatalog, labelCents } from "../src/billing/catalog";
import { runScheduled } from "../src/cron";
import { clearCatalogCache } from "../src/routes/admin";
import { ADMIN, USER, adminTok, harness, tok, type Harness } from "./fakes";

const product = (over: Partial<Stripe.Product> = {}) =>
  ({ id: "prod_1", object: "product", name: "EUPHORIA Premium", active: true, tax_code: "txcd_10303002", ...over }) as Stripe.Product;

const price = (id: string, over: Partial<Record<string, unknown>> = {}) =>
  ({
    id,
    object: "price",
    active: true,
    type: "recurring",
    currency: "usd",
    unit_amount: 499,
    tax_behavior: "exclusive",
    lookup_key: "euphoria_premium_monthly",
    recurring: { interval: "month", interval_count: 1 },
    product: product(),
    ...over,
  }) as unknown as Stripe.Price;

describe("labelCents reads the advertised amount", () => {
  it("finds the first dollar amount", () => {
    expect(labelCents("$4.99 / month")).toBe(499);
    expect(labelCents("US$49.99 a year")).toBe(4999);
    expect(labelCents("$5 / month")).toBe(500);
    expect(labelCents("$4,99")).toBe(499);
    expect(labelCents("Free")).toBeNull();
    expect(labelCents(null)).toBeNull();
  });
});

describe("Stripe catalogue check (read-only)", () => {
  let h: Harness;
  beforeEach(() => {
    clearCatalogCache();
    h = harness({ STRIPE_PRICE_ID: "price_m", STRIPE_PRICE_ID_YEARLY: "price_y", STRIPE_TAX_MODE: "managed_payments" });
    h.billing.prices.set("price_m", price("price_m"));
    h.billing.prices.set("price_y", price("price_y", {
      unit_amount: 4999, lookup_key: "euphoria_premium_yearly", recurring: { interval: "year", interval_count: 1 },
    }));
  });
  const labels = { monthly: "$4.99 / month", yearly: "$49.99 / year" };

  it("passes the owner's configuration: $4.99/month and $49.99/year before tax on one product", async () => {
    const r = await checkCatalog(h.deps.cfg.stripe!, h.billing, labels);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.plans.map((p) => [p.plan, p.unitAmount, p.interval, p.taxBehavior])).toEqual([
      ["monthly", 499, "month", "exclusive"],
      ["yearly", 4999, "year", "exclusive"],
    ]);
    expect(r.product).toEqual({ id: "prod_1", name: "EUPHORIA Premium", active: true, taxCode: "txcd_10303002" });
    expect(r.notes.join(" ")).toMatch(/provisional/);
  });

  it("flags a price that doesn't match what the site advertises", async () => {
    h.billing.prices.set("price_m", price("price_m", { unit_amount: 599 }));
    const r = await checkCatalog(h.deps.cfg.stripe!, h.billing, labels);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      'Monthly: the site advertises "$4.99 / month" but Stripe charges $5.99. Fix the label (Admin → Settings) or the price.',
    ]);
  });

  it("flags archived, wrong-interval, wrong-currency, untaxed and split-product setups", async () => {
    h.billing.prices.set("price_m", price("price_m", { active: false, tax_behavior: "unspecified", currency: "eur" }));
    h.billing.prices.set("price_y", price("price_y", {
      unit_amount: 4999, recurring: { interval: "month", interval_count: 12 }, product: product({ id: "prod_2", tax_code: null }),
    }));
    const r = await checkCatalog(h.deps.cfg.stripe!, h.billing, labels);
    expect(r.problems).toEqual([
      "Monthly: the price is archived in Stripe.",
      "Monthly: prices are set in USD (this one is eur).",
      "Monthly: tax behaviour is unspecified; set it to exclusive (prices before tax).",
      "Annual: the price must bill every 1 year (it bills every 12 month).",
      "Monthly and Annual are on different Stripe products; put both prices on one product.",
    ]);
  });

  it("flags a missing tax code, which Managed Payments refuses", async () => {
    h.billing.prices.set("price_m", price("price_m", { product: product({ tax_code: null }) }));
    h.billing.prices.set("price_y", price("price_y", {
      unit_amount: 4999, recurring: { interval: "year", interval_count: 1 }, product: product({ tax_code: null }),
    }));
    const r = await checkCatalog(h.deps.cfg.stripe!, h.billing, labels);
    expect(r.problems).toEqual(["The product has no tax code; Managed Payments refuses checkout without an eligible one."]);
  });

  it("reports an unreadable price id and notes when Annual isn't on sale", async () => {
    const monthlyOnly = harness({ STRIPE_PRICE_ID: "price_gone" });
    const r = await checkCatalog(monthlyOnly.deps.cfg.stripe!, monthlyOnly.billing, labels);
    expect(r.problems).toEqual(["Monthly: price price_gone couldn't be read (resource_missing)."]);
    expect(r.notes).toContain("Annual isn't on sale: STRIPE_PRICE_ID_YEARLY is not set.");
  });

  it("is admin-only (unlocked), and reads the labels from the site settings", async () => {
    h.repo.settings.set("premium_price_label", "$4.99 / month");
    h.repo.settings.set("premium_price_label_yearly", "$59.99 / year");
    expect((await h.call("GET", "/api/admin/billing-check")).status).toBe(401);
    expect((await h.call("GET", "/api/admin/billing-check", { token: tok(USER, "aal2") })).status).toBe(403);
    expect((await h.call("GET", "/api/admin/billing-check", { token: tok(ADMIN, "aal1") })).status).toBe(403);
    expect((await h.call("GET", "/api/admin/billing-check", { token: tok(ADMIN, "aal2") })).status).toBe(403);
    const res = await h.call("GET", "/api/admin/billing-check", { token: adminTok(h) });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(false);
    expect(body.problems[0]).toMatch(/advertises "\$59\.99 \/ year" but Stripe charges \$49\.99/);
  });

  it("the nightly job logs catalogue problems without failing", async () => {
    h.billing.prices.set("price_m", price("price_m", { active: false }));
    const logged: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try {
      const report = await runScheduled(h.deps);
      expect(report.catalogProblems).toBe(1);
      expect(report.tokensPurged).toBe(true);
    } finally {
      console.error = original;
    }
    expect(logged).toEqual(["Stripe catalogue: Monthly: the price is archived in Stripe."]);
  });
});
