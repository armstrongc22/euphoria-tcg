/**
 * Read-only sanity check of the Stripe catalogue this deployment sells
 * (needs Products/Prices: Read on the restricted key; never writes).
 *
 * It catches configuration mistakes before a reader is charged: a wrong or
 * archived price id, the wrong interval or currency, an unspecified tax
 * behaviour, prices on different products, a product without a tax code,
 * and, above all, a price that doesn't match what the site advertises
 * (site settings premium_price_label / premium_price_label_yearly).
 *
 * Shown to admins (GET /api/admin/billing-check) and logged by the nightly
 * cron. It never blocks checkout: Stripe remains the source of truth.
 */
import type Stripe from "stripe";
import type { StripeConfig } from "../config";
import type { BillingProvider, Plan } from "./provider";

export interface CatalogPlan {
  plan: Plan;
  priceId: string;
  active: boolean | null;
  unitAmount: number | null;
  currency: string | null;
  interval: string | null;
  intervalCount: number | null;
  taxBehavior: string | null;
  lookupKey: string | null;
  label: string | null;
}

export interface CatalogReport {
  ok: boolean;
  livemode: boolean;
  taxMode: StripeConfig["taxMode"];
  plans: CatalogPlan[];
  product: { id: string; name: string | null; active: boolean; taxCode: string | null } | null;
  problems: string[];
  notes: string[];
}

const INTERVAL: Record<Plan, string> = { monthly: "month", yearly: "year" };
const NAME: Record<Plan, string> = { monthly: "Monthly", yearly: "Annual" };

/** The first dollar amount in a display label, in cents ("$4.99 / month" → 499), or null. */
export function labelCents(label: string | null | undefined): number | null {
  const m = /\$\s?(\d{1,6}(?:[.,]\d{1,2})?)/.exec(label ?? "");
  if (!m) return null;
  const [whole, frac = ""] = m[1]!.split(/[.,]/);
  return Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
}

export async function checkCatalog(
  cfg: StripeConfig,
  billing: Pick<BillingProvider, "retrievePrice">,
  labels: Partial<Record<Plan, string | null>>,
): Promise<CatalogReport> {
  const problems: string[] = [];
  const notes: string[] = [];
  const plans: CatalogPlan[] = [];
  const products = new Map<string, Stripe.Product>();

  const wanted: Array<[Plan, string | null]> = [["monthly", cfg.priceId], ["yearly", cfg.yearlyPriceId]];
  for (const [plan, priceId] of wanted) {
    if (!priceId) {
      if (plan === "yearly") notes.push("Annual isn't on sale: STRIPE_PRICE_ID_YEARLY is not set.");
      continue;
    }
    const label = labels[plan] ?? null;
    let price: Stripe.Price;
    try {
      price = await billing.retrievePrice(priceId);
    } catch (e) {
      problems.push(`${NAME[plan]}: price ${priceId} couldn't be read (${(e as { code?: string }).code ?? "error"}).`);
      plans.push({ plan, priceId, active: null, unitAmount: null, currency: null, interval: null, intervalCount: null, taxBehavior: null, lookupKey: null, label });
      continue;
    }
    const row: CatalogPlan = {
      plan,
      priceId,
      active: price.active,
      unitAmount: price.unit_amount,
      currency: price.currency,
      interval: price.recurring?.interval ?? null,
      intervalCount: price.recurring?.interval_count ?? null,
      taxBehavior: price.tax_behavior ?? null,
      lookupKey: price.lookup_key ?? null,
      label,
    };
    plans.push(row);
    const n = NAME[plan];
    if (!price.active) problems.push(`${n}: the price is archived in Stripe.`);
    if (price.type !== "recurring" || row.interval !== INTERVAL[plan] || row.intervalCount !== 1) {
      problems.push(`${n}: the price must bill every 1 ${INTERVAL[plan]} (it bills every ${row.intervalCount ?? "?"} ${row.interval ?? "?"}).`);
    }
    if (row.currency !== "usd") problems.push(`${n}: prices are set in USD (this one is ${row.currency}).`);
    if (!row.taxBehavior || row.taxBehavior === "unspecified") {
      problems.push(`${n}: tax behaviour is unspecified; set it to exclusive (prices before tax).`);
    } else if (row.taxBehavior !== "exclusive") {
      notes.push(`${n}: tax behaviour is ${row.taxBehavior} (the plan is exclusive: prices before tax).`);
    }
    const advertised = labelCents(label);
    if (label && advertised === null) notes.push(`${n}: the price label "${label}" has no $ amount to compare.`);
    if (advertised !== null && row.unitAmount !== null && advertised !== row.unitAmount) {
      problems.push(
        `${n}: the site advertises "${label}" but Stripe charges $${(row.unitAmount / 100).toFixed(2)}. Fix the label (Admin → Settings) or the price.`,
      );
    }
    if (price.product && typeof price.product === "object" && !("deleted" in price.product && price.product.deleted)) {
      products.set(price.product.id, price.product as Stripe.Product);
    }
  }

  if (products.size > 1) problems.push("Monthly and Annual are on different Stripe products; put both prices on one product.");
  const p = [...products.values()][0] ?? null;
  const taxCode = p ? (typeof p.tax_code === "string" ? p.tax_code : p.tax_code?.id ?? null) : null;
  if (p) {
    if (!p.active) problems.push("The Stripe product is archived.");
    if (!taxCode) {
      problems.push(
        cfg.taxMode === "managed_payments"
          ? "The product has no tax code; Managed Payments refuses checkout without an eligible one."
          : "The product has no tax code.",
      );
    } else if (taxCode === "txcd_10303002") {
      notes.push("Tax code txcd_10303002 (digital periodicals) is provisional until confirmed with an accountant.");
    }
  }

  return {
    ok: problems.length === 0,
    livemode: cfg.livemode,
    taxMode: cfg.taxMode,
    plans,
    product: p ? { id: p.id, name: p.name ?? null, active: p.active, taxCode } : null,
    problems,
    notes,
  };
}
