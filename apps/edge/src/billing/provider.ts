/**
 * Stripe behind a narrow port, so routes and webhook logic are testable with a
 * fake and the SDK surface we depend on stays small and explicit.
 *
 * Pinned to stripe-node 23.2.0 (API 2026-11-18.endive). Configure the Stripe
 * webhook endpoint with the SAME API version and the "Snapshot" payload style.
 */
import Stripe from "stripe";
import type { StripeConfig } from "../config";

export type Plan = "monthly" | "yearly";

/** The plans this deployment sells: monthly always, yearly once its price is configured. */
export function offeredPlans(cfg: StripeConfig): Plan[] {
  return cfg.yearlyPriceId ? ["monthly", "yearly"] : ["monthly"];
}

/** The Stripe Price for a plan, or null when the plan isn't offered. */
export function priceForPlan(cfg: StripeConfig, plan: Plan): string | null {
  return plan === "monthly" ? cfg.priceId : cfg.yearlyPriceId;
}

/**
 * Tags every Checkout Session from this integration so the Dashboard can
 * separate it from other flows (API 2026-03-25.dahlia and later). Stripe asks
 * for a fixed label ending in 8 random letters; keep it stable.
 */
export const CHECKOUT_INTEGRATION_ID = "euphoria_premium_hosted_cuhuexdl";

export interface CheckoutRequest {
  customerId: string;
  userId: string;
  /** The Stripe Price chosen by the reader (resolved by the route from the plan). */
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  /**
   * Unix seconds when the first payment is due, when an access grant (gift,
   * founding member, Substack migration…) already covers the reader until then.
   * Stripe shows the time before it as a free trial. Null/absent = pay today.
   */
  trialEnd?: number | null;
}

export interface BillingProvider {
  readonly livemode: boolean;
  createCustomer(email: string | null, userId: string): Promise<string>;
  createCheckoutSession(req: CheckoutRequest): Promise<{ id: string; url: string }>;
  createPortalSession(customerId: string, returnUrl: string): Promise<string>;
  retrieveSubscription(id: string): Promise<Stripe.Subscription>;
  listCustomerSubscriptions(customerId: string): Promise<Stripe.Subscription[]>;
  retrieveInvoice(id: string): Promise<Stripe.Invoice>;
  retrieveCharge(id: string): Promise<Stripe.Charge>;
  /** Read-only catalogue check (Products/Prices: Read). The product is expanded. */
  retrievePrice(id: string): Promise<Stripe.Price>;
  /** Verifies the Stripe-Signature header (HMAC + timestamp tolerance). Throws if invalid. */
  constructEvent(rawBody: string, signature: string): Promise<Stripe.Event>;
}

/** Builds Checkout parameters for the configured tax mode (pure; unit-tested). */
export function buildCheckoutParams(cfg: StripeConfig, req: CheckoutRequest): Stripe.Checkout.SessionCreateParams {
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: "subscription",
    customer: req.customerId,
    client_reference_id: req.userId,
    line_items: [{ price: req.priceId, quantity: 1 }],
    metadata: { user_id: req.userId },
    subscription_data: {
      metadata: { user_id: req.userId },
      ...(req.trialEnd ? { trial_end: req.trialEnd } : {}),
    },
    // Off unless a promotion is running, so readers aren't sent hunting for codes.
    ...(cfg.promotionCodes ? { allow_promotion_codes: true } : {}),
    success_url: req.successUrl,
    cancel_url: req.cancelUrl,
    integration_identifier: CHECKOUT_INTEGRATION_ID,
  };
  if (cfg.taxMode === "stripe_tax") {
    // Stripe calculates + collects; registrations/filing remain the merchant's.
    params.automatic_tax = { enabled: true };
    params.billing_address_collection = "required";
    params.customer_update = { address: "auto", name: "auto" };
  } else if (cfg.taxMode === "managed_payments") {
    // Stripe as merchant of record. Docs: automatic_tax, customer_update[name|address],
    // payment_method_types, adaptive_pricing, tax_id_collection, invoice_creation and
    // subscription_data.invoice_settings must NOT be sent with managed payments.
    params.managed_payments = { enabled: true };
  }
  return params;
}

export class StripeBillingProvider implements BillingProvider {
  private readonly stripe: Stripe;

  constructor(private readonly cfg: StripeConfig) {
    this.stripe = new Stripe(cfg.secretKey, {
      httpClient: Stripe.createFetchHttpClient(),
      maxNetworkRetries: 2,
      appInfo: { name: "euphoria-universe-edge" },
    });
  }

  get livemode(): boolean {
    return this.cfg.livemode;
  }

  async createCustomer(email: string | null, userId: string): Promise<string> {
    const c = await this.stripe.customers.create(
      { ...(email ? { email } : {}), metadata: { user_id: userId } },
      // One Stripe customer per user even if two checkout clicks race.
      { idempotencyKey: `customer-${this.cfg.livemode ? "live" : "test"}-${userId}` },
    );
    return c.id;
  }

  async createCheckoutSession(req: CheckoutRequest): Promise<{ id: string; url: string }> {
    const s = await this.stripe.checkout.sessions.create(buildCheckoutParams(this.cfg, req));
    if (!s.url) throw new Error("Stripe returned a Checkout Session without a URL");
    return { id: s.id, url: s.url };
  }

  async createPortalSession(customerId: string, returnUrl: string): Promise<string> {
    const s = await this.stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
    return s.url;
  }

  retrieveSubscription(id: string): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.retrieve(id, { expand: ["items.data.price"] });
  }

  async listCustomerSubscriptions(customerId: string): Promise<Stripe.Subscription[]> {
    const list = await this.stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 20,
      expand: ["data.items.data.price"],
    });
    return list.data;
  }

  retrieveInvoice(id: string): Promise<Stripe.Invoice> {
    return this.stripe.invoices.retrieve(id);
  }

  retrieveCharge(id: string): Promise<Stripe.Charge> {
    return this.stripe.charges.retrieve(id);
  }

  retrievePrice(id: string): Promise<Stripe.Price> {
    return this.stripe.prices.retrieve(id, { expand: ["product"] });
  }

  constructEvent(rawBody: string, signature: string): Promise<Stripe.Event> {
    if (!this.cfg.webhookSecret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
    return this.stripe.webhooks.constructEventAsync(
      rawBody, signature, this.cfg.webhookSecret, undefined, Stripe.createSubtleCryptoProvider());
  }
}
