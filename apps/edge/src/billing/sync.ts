/**
 * Stripe → Postgres synchronisation and webhook processing.
 *
 * Principles (each one covered by test/billing.test.ts):
 *  - Signature first: an unverifiable payload is rejected before anything else.
 *  - Mode isolation: an event whose livemode differs from this deployment's is
 *    acknowledged and ignored, so test events can never touch live entitlements.
 *  - Exactly-once effect: the stripe_events ledger skips events already
 *    processed; a failed event is recorded and retried by Stripe.
 *  - Order independence: we never trust the (possibly stale) object inside an
 *    event — every subscription/invoice change re-reads the CURRENT object from
 *    Stripe before writing, so late or out-of-order deliveries converge.
 */
import type Stripe from "stripe";
import type { InvoiceRow, MoneyEventRow, Repo, SubscriptionRow } from "../db";
import { isUuid } from "../http";
import { countryAllowed, knownCountry, parseCountryPolicy } from "./regions";
import type { BillingProvider } from "./provider";

const iso = (unix: number | null | undefined): string | null =>
  typeof unix === "number" && unix > 0 ? new Date(unix * 1000).toISOString() : null;

const idOf = (v: string | { id: string } | null | undefined): string | null =>
  v == null ? null : typeof v === "string" ? v : v.id;

export function subscriptionToRow(sub: Stripe.Subscription, userId: string, nowIso: string): SubscriptionRow {
  // API ≥ 2025-03-31.basil: billing periods live on subscription items.
  const item = sub.items.data[0];
  const price = item?.price ?? null;
  return {
    stripe_subscription_id: sub.id,
    user_id: userId,
    stripe_customer_id: idOf(sub.customer) ?? "",
    livemode: sub.livemode,
    status: sub.status,
    price_id: price?.id ?? null,
    product_id: price ? idOf(price.product as string | { id: string }) : null,
    unit_amount: price?.unit_amount ?? null,
    currency: price?.currency ?? null,
    billing_interval: price?.recurring?.interval ?? null,
    interval_count: price?.recurring?.interval_count ?? null,
    current_period_start: iso(item?.current_period_start),
    current_period_end: iso(item?.current_period_end),
    cancel_at_period_end: sub.cancel_at_period_end,
    cancel_at: iso(sub.cancel_at),
    canceled_at: iso(sub.canceled_at),
    ended_at: iso(sub.ended_at),
    trial_end: iso(sub.trial_end),
    stripe_created_at: iso(sub.created),
    synced_at: nowIso,
  };
}

export function invoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  // API ≥ basil: invoice.subscription moved to invoice.parent.subscription_details.
  const details = inv.parent?.type === "subscription_details" ? inv.parent.subscription_details : null;
  return details ? idOf(details.subscription as string | { id: string }) : null;
}

export function invoiceToRow(inv: Stripe.Invoice, userId: string | null): InvoiceRow {
  const taxes = inv.total_taxes;
  return {
    stripe_invoice_id: inv.id ?? "",
    user_id: userId,
    stripe_customer_id: idOf(inv.customer) ?? "",
    stripe_subscription_id: invoiceSubscriptionId(inv),
    livemode: inv.livemode,
    status: inv.status ?? null,
    billing_reason: inv.billing_reason ?? null,
    currency: inv.currency,
    amount_due: inv.amount_due,
    amount_paid: inv.amount_paid,
    total: inv.total,
    tax: Array.isArray(taxes) ? taxes.reduce((sum, t) => sum + (t.amount ?? 0), 0) : null,
    period_start: iso(inv.period_start),
    period_end: iso(inv.period_end),
    paid_at: iso(inv.status_transitions?.paid_at),
    hosted_invoice_url: inv.hosted_invoice_url ?? null,
    stripe_created_at: iso(inv.created),
    billing_country: knownCountry(inv.customer_address?.country ?? null),
    review_reason: null,
  };
}

export interface SyncDeps {
  repo: Repo;
  billing: BillingProvider;
  now: () => Date;
}

export class BillingSync {
  constructor(private readonly d: SyncDeps) {}

  /** Resolves our user for a Stripe customer; falls back to metadata we set at creation. */
  private async userFor(customerId: string | null, metadataUserId?: string | null): Promise<string | null> {
    if (customerId) {
      const mapped = await this.d.repo.getUserIdForCustomer(customerId);
      if (mapped) return mapped;
    }
    if (customerId && isUuid(metadataUserId)) {
      await this.d.repo.insertBillingCustomer(metadataUserId, this.d.billing.livemode, customerId);
      return metadataUserId;
    }
    return null;
  }

  async syncSubscription(sub: Stripe.Subscription): Promise<SubscriptionRow> {
    const customerId = idOf(sub.customer);
    const userId = await this.userFor(customerId, sub.metadata?.["user_id"] ?? null);
    if (!userId) {
      // Throwing makes the webhook fail → Stripe retries; by then the mapping
      // from checkout.session.completed normally exists.
      throw new Error(`No user is linked to Stripe customer ${customerId ?? "(none)"}`);
    }
    const row = subscriptionToRow(sub, userId, this.d.now().toISOString());
    await this.d.repo.upsertSubscription(row);
    return row;
  }

  async syncSubscriptionById(id: string): Promise<SubscriptionRow> {
    return this.syncSubscription(await this.d.billing.retrieveSubscription(id));
  }

  /** Pulls every subscription for a customer (used after checkout return and by support). */
  async syncCustomer(customerId: string): Promise<SubscriptionRow[]> {
    const subs = await this.d.billing.listCustomerSubscriptions(customerId);
    const rows: SubscriptionRow[] = [];
    for (const s of subs) rows.push(await this.syncSubscription(s));
    return rows;
  }

  private async moneyRow(
    kind: "refund" | "dispute",
    obj: { id: string; amount: number; currency: string; status: string | null; reason: string | null; created: number; charge: string | { id: string } | null },
    livemode: boolean,
  ): Promise<MoneyEventRow> {
    const chargeId = idOf(obj.charge);
    let customerId: string | null = null;
    if (chargeId) {
      const charge = await this.d.billing.retrieveCharge(chargeId);
      customerId = idOf(charge.customer as string | { id: string } | null);
    }
    const userId = customerId ? await this.d.repo.getUserIdForCustomer(customerId) : null;
    void kind;
    return {
      id: obj.id,
      stripe_charge_id: chargeId,
      stripe_customer_id: customerId,
      user_id: userId,
      livemode,
      amount: obj.amount,
      currency: obj.currency,
      status: obj.status,
      reason: obj.reason,
      stripe_created_at: iso(obj.created),
    };
  }

  /** Applies one verified event. Unknown types are a no-op. */
  async apply(event: Stripe.Event): Promise<void> {
    const type = event.type as string;
    const obj = event.data.object as unknown as Record<string, unknown> & { id: string };

    if (
      type === "checkout.session.completed" ||
      type === "checkout.session.async_payment_succeeded" ||
      type === "checkout.session.async_payment_failed"
    ) {
      // Access always follows the subscription's own status; these events only
      // link the customer and pull the subscription. A delayed payment method
      // completes the session unpaid, so success is counted only once paid.
      const session = obj as unknown as Stripe.Checkout.Session;
      if (session.mode !== "subscription") return;
      const customerId = idOf(session.customer);
      const claimed = session.client_reference_id ?? session.metadata?.["user_id"] ?? null;
      // The Worker maps the customer before it creates a session, so the
      // session's client_reference_id is only ever cross-checked, never used to
      // create a mapping: anything else that can make a session (a Payment
      // Link, whose URL lets the visitor choose client_reference_id) must not
      // be able to point a payment at somebody's account. An unmapped customer
      // falls back to the subscription's own metadata, which only the session's
      // creator can set (syncSubscription).
      if (customerId && isUuid(claimed)) {
        const existing = await this.d.repo.getUserIdForCustomer(customerId);
        if (existing && existing !== claimed) {
          throw new Error(`Checkout ${session.id} names user ${claimed} but customer ${customerId} belongs to another user`);
        }
      }
      const subId = idOf(session.subscription);
      if (subId) {
        const row = await this.syncSubscriptionById(subId);
        const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
        if (!paid || type === "checkout.session.async_payment_failed") return;
        await this.d.repo.insertAnalyticsEvent({
          event: "subscribe_success", chapter_id: null, page: null, visitor_id: null, user_id: row.user_id,
          cta: null, referrer_host: null, utm_source: null, utm_medium: null, utm_campaign: null, country: null,
        }).catch(() => undefined);
      }
      return;
    }

    if (type.startsWith("customer.subscription.")) {
      await this.syncSubscriptionById(obj.id);
      return;
    }

    if (type.startsWith("invoice.") && !type.startsWith("invoice_payment.")) {
      if (type === "invoice.deleted") return;
      const inv = await this.d.billing.retrieveInvoice(obj.id);
      const customerId = idOf(inv.customer);
      const userId = customerId ? await this.d.repo.getUserIdForCustomer(customerId) : null;
      const row = invoiceToRow(inv, userId);
      // The IP check at checkout is only a first filter; the billing address is
      // what decides the tax country. Flag (never refund) a paid invoice from a
      // country Premium isn't offered in, for a person to review.
      if (row.billing_country && row.amount_paid > 0) {
        const policy = parseCountryPolicy(await this.d.repo.getSetting("premium_countries"));
        if (!countryAllowed(policy, row.billing_country)) {
          row.review_reason = "billing_country_not_offered";
          console.warn(`Invoice ${row.stripe_invoice_id}: billing country ${row.billing_country} is outside premium_countries; flagged for review.`);
        }
      }
      await this.d.repo.upsertInvoice(row);
      const subId = invoiceSubscriptionId(inv);
      if (subId) await this.syncSubscriptionById(subId);
      return;
    }

    if (type === "refund.created" || type === "refund.updated" || type === "refund.failed" || type === "charge.refund.updated") {
      const r = obj as unknown as Stripe.Refund;
      await this.d.repo.upsertRefund(await this.moneyRow("refund", {
        id: r.id, amount: r.amount, currency: r.currency, status: r.status ?? null,
        reason: r.reason ?? null, created: r.created, charge: r.charge as string | { id: string } | null,
      }, event.livemode));
      return;
    }

    if (type.startsWith("charge.dispute.")) {
      const dp = obj as unknown as Stripe.Dispute;
      await this.d.repo.upsertDispute(await this.moneyRow("dispute", {
        id: dp.id, amount: dp.amount, currency: dp.currency, status: dp.status ?? null,
        reason: dp.reason ?? null, created: dp.created, charge: dp.charge as string | { id: string } | null,
      }, event.livemode));
      return;
    }
  }
}

export type WebhookOutcome =
  | { status: 200; body: { received: true; ignored?: string; duplicate?: boolean } }
  | { status: 400; body: { error: "invalid_signature" } }
  | { status: 500; body: { error: "processing_failed" } };

/** The full webhook pipeline: verify → mode check → ledger → apply → record. */
export async function processWebhook(
  deps: SyncDeps,
  rawBody: string,
  signature: string | null,
): Promise<WebhookOutcome> {
  if (!signature) return { status: 400, body: { error: "invalid_signature" } };
  let event: Stripe.Event;
  try {
    event = await deps.billing.constructEvent(rawBody, signature);
  } catch {
    return { status: 400, body: { error: "invalid_signature" } };
  }
  if (event.livemode !== deps.billing.livemode) {
    return { status: 200, body: { received: true, ignored: "mode_mismatch" } };
  }
  const fresh = await deps.repo.stripeEventBegin(event.id, event.type, event.livemode, iso(event.created));
  if (!fresh) return { status: 200, body: { received: true, duplicate: true } };
  try {
    await new BillingSync(deps).apply(event);
    await deps.repo.stripeEventFinish(event.id, null);
    return { status: 200, body: { received: true } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`Stripe event ${event.id} (${event.type}) failed: ${msg}`);
    await deps.repo.stripeEventFinish(event.id, msg).catch(() => undefined);
    return { status: 500, body: { error: "processing_failed" } };
  }
}
