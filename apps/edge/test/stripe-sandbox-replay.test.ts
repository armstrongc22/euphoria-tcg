// @vitest-environment node
/**
 * Replays REAL Stripe events recorded in the Euphoria Universe sandbox on
 * 2026-11-28 (API 2026-11-18.endive, test clocks), through the production
 * webhook pipeline with Stripe's own signature verification:
 *
 *   A  Managed Payments checkout (monthly) → switched to annual (the difference
 *      invoiced at once, as the portal does) → that $45.00 charge refunded;
 *   B  Managed Payments checkout (monthly) → three monthly renewals;
 *   C  Managed Payments checkout (monthly) → cancel at period end → ended;
 *   D  a standard subscription whose renewal card fails → past_due → retries
 *      exhausted → cancelled. (Managed Payments doesn't let the merchant swap
 *      in a failing card, so this path used a non-Managed subscription; the
 *      Worker treats both identically.)
 *
 * Only the event types the production endpoint subscribes to are delivered
 * (JANUARY_LAUNCH_CHECKLIST.md §7.3). The Worker re-reads objects from Stripe;
 * here a re-read returns the latest snapshot Stripe had sent by then (or the
 * first one, for an object that existed before its own event arrived).
 * Sanitised: receipt/invoice links, client secrets and card fingerprints were
 * removed. No keys were ever part of the data.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import type { BillingProvider } from "../src/billing/provider";
import { processWebhook, subscriptionToRow } from "../src/billing/sync";
import type { SubscriptionRow } from "../src/db";
import { FakeRepo } from "./fakes";

interface RecordedEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  api_version: string;
  delivered: boolean;
  data: { object: Record<string, unknown> & { id: string; object: string }; previous_attributes?: unknown };
}

const EVENTS: RecordedEvent[] = JSON.parse(
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/stripe-sandbox-lifecycle.json"), "utf8"),
);
const SECRET = "whsec_sandbox_replay";

const A = { user: "11111111-1111-4111-8111-11111111aaaa", customer: "cus_ViDn2OsAZVvRmp", sub: "sub_1UgnMQ2212bxuTMOC1BMX39L" };
const B = { user: "22222222-2222-4222-8222-22222222bbbb", customer: "cus_ViDoEMV821rWRy", sub: "sub_1UgnN12212bxuTMOog3KKGmz" };
const C = { user: "33333333-3333-4333-8333-33333333cccc", customer: "cus_ViDpfZAlPwYab5", sub: "sub_1UgnOJ2212bxuTMOKYaImM3B" };
const D = { user: "44444444-4444-4444-8444-44444444dddd", customer: "cus_ViDsj0lYksYfz5", sub: "sub_1UgnR02212bxuTMOox0rtRkl" };
const MONTHLY = "price_1Ugmjx2212bxuTMObD7HuFnJ";
const ANNUAL = "price_1Ugmjy2212bxuTMOZPtCDZJU";

/** Stripe "as it was": the latest snapshot seen so far, else the first one recorded. */
class SnapshotStripe implements BillingProvider {
  readonly livemode = false;
  private readonly sdk = new Stripe("sk_test_replay_only");
  private readonly latest = new Map<string, Record<string, unknown>>();
  private readonly first = new Map<string, Record<string, unknown>>();

  constructor(all: RecordedEvent[]) {
    for (const e of all) if (!this.first.has(e.data.object.id)) this.first.set(e.data.object.id, e.data.object);
  }
  see(e: RecordedEvent): void { this.latest.set(e.data.object.id, e.data.object); }
  seeAll(all: RecordedEvent[]): void { for (const e of all) this.see(e); }
  private get<T>(id: string): T {
    const o = this.latest.get(id) ?? this.first.get(id);
    if (!o) throw new Error(`Stripe has no ${id}`);
    return o as unknown as T;
  }
  retrieveSubscription(id: string) { return Promise.resolve(this.get<Stripe.Subscription>(id)); }
  retrieveInvoice(id: string) { return Promise.resolve(this.get<Stripe.Invoice>(id)); }
  retrieveCharge(id: string) { return Promise.resolve(this.get<Stripe.Charge>(id)); }
  listCustomerSubscriptions(customerId: string) {
    const ids = new Set([...this.first.values()].filter((o) => o.object === "subscription" && o.customer === customerId).map((o) => o.id as string));
    return Promise.resolve([...ids].map((id) => this.get<Stripe.Subscription>(id)));
  }
  constructEvent(raw: string, signature: string) {
    return this.sdk.webhooks.constructEventAsync(raw, signature, SECRET, undefined, Stripe.createSubtleCryptoProvider());
  }
  createCustomer(): Promise<string> { throw new Error("not used in replay"); }
  retrievePrice(): Promise<Stripe.Price> { throw new Error("not used in replay"); }
  createCheckoutSession(): Promise<{ id: string; url: string }> { throw new Error("not used in replay"); }
  createPortalSession(): Promise<string> { throw new Error("not used in replay"); }
}

const signer = new Stripe("sk_test_replay_only");
async function deliver(stripe: SnapshotStripe, repo: FakeRepo, e: RecordedEvent) {
  const payload = JSON.stringify({
    id: e.id, object: "event", api_version: e.api_version, created: e.created, livemode: e.livemode,
    pending_webhooks: 1, request: { id: null, idempotency_key: null }, type: e.type, data: e.data,
  });
  const header = await signer.webhooks.generateTestHeaderStringAsync({ payload, secret: SECRET });
  return processWebhook({ repo, billing: stripe, now: () => new Date(e.created * 1000) }, payload, header);
}

/** Mirrors public.has_premium_access for one row (the SQL itself is tested on Postgres in packages/core). */
function unlocks(row: SubscriptionRow | undefined, nowMs: number, graceDays = 7): boolean {
  if (!row || !["active", "trialing", "past_due"].includes(row.status)) return false;
  if (row.current_period_end === null) return row.status !== "past_due";
  return Date.parse(row.current_period_end) + graceDays * 86_400_000 > nowMs;
}

const delivered = EVENTS.filter((e) => e.delivered);
const stable = (rows: Iterable<SubscriptionRow>) =>
  [...rows].map(({ synced_at: _ignored, ...rest }) => rest).sort((a, b) => a.stripe_subscription_id.localeCompare(b.stripe_subscription_id));

async function replayInOrder() {
  const stripe = new SnapshotStripe(EVENTS);
  const repo = new FakeRepo();
  const history = new Map<string, Array<{ status: string; price: string | null; cancelAtPeriodEnd: boolean }>>();
  const outcomes: number[] = [];
  for (const e of EVENTS) {
    stripe.see(e);
    if (!e.delivered) continue;
    outcomes.push((await deliver(stripe, repo, e)).status);
    for (const row of repo.subscriptions.values()) {
      const h = history.get(row.stripe_subscription_id) ?? [];
      const last = h.at(-1);
      if (!last || last.status !== row.status || last.price !== row.price_id || last.cancelAtPeriodEnd !== row.cancel_at_period_end) {
        h.push({ status: row.status, price: row.price_id, cancelAtPeriodEnd: row.cancel_at_period_end });
      }
      history.set(row.stripe_subscription_id, h);
    }
  }
  return { stripe, repo, history, outcomes };
}

describe("real sandbox lifecycle (Managed Payments + test clocks) through the webhook pipeline", () => {
  it("the recording is what production will receive: API 2026-11-18.endive, test mode, all signed and accepted", async () => {
    expect(new Set(EVENTS.map((e) => e.api_version))).toEqual(new Set(["2026-11-18.endive"]));
    expect(EVENTS.every((e) => e.livemode === false)).toBe(true);
    expect(delivered.length).toBeGreaterThan(30);
    const { outcomes } = await replayInOrder();
    expect(outcomes.every((s) => s === 200)).toBe(true);
  });

  it("successful payments: each hosted checkout links the reader and counts one sale", async () => {
    const { repo } = await replayInOrder();
    for (const r of [A, B, C]) expect(repo.customers).toContainEqual({ user_id: r.user, livemode: false, customer: r.customer });
    // D never went through Checkout; its subscription metadata links it.
    expect(repo.customers).toContainEqual({ user_id: D.user, livemode: false, customer: D.customer });
    expect(repo.analytics.filter((e) => e.event === "subscribe_success").map((e) => e.user_id).sort())
      .toEqual([A.user, B.user, C.user].sort());
  });

  it("plan change: monthly → annual is mirrored with the new price, interval and paid-through date", async () => {
    const { repo, history } = await replayInOrder();
    expect(history.get(A.sub)?.map((h) => h.price)).toEqual([MONTHLY, ANNUAL]);
    expect(repo.subscriptions.get(A.sub)).toMatchObject({
      status: "active", price_id: ANNUAL, billing_interval: "year", unit_amount: 4999,
      current_period_end: "2027-11-28T15:15:47.000Z",
    });
    const upgrade = [...repo.invoices.values()].find((i) => i.billing_reason === "subscription_update");
    expect(upgrade).toMatchObject({ user_id: A.user, status: "paid", amount_paid: 4500 });
  });

  it("refunds are recorded against the reader; access follows the subscription, not the refund", async () => {
    const { repo } = await replayInOrder();
    expect([...repo.refunds.values()]).toEqual([
      expect.objectContaining({ user_id: A.user, amount: 4500, currency: "usd", status: "succeeded", stripe_customer_id: A.customer }),
    ]);
    expect(unlocks(repo.subscriptions.get(A.sub), Date.parse("2027-06-01T00:00:00Z"))).toBe(true);
  });

  it("renewals: three paid monthly renewals keep access running to the latest period end", async () => {
    const { repo } = await replayInOrder();
    const paid = [...repo.invoices.values()].filter((i) => i.stripe_subscription_id === B.sub && i.status === "paid");
    expect(paid.map((i) => i.billing_reason).sort()).toEqual(
      ["subscription_create", "subscription_cycle", "subscription_cycle", "subscription_cycle"]);
    const row = repo.subscriptions.get(B.sub);
    expect(row).toMatchObject({ status: "active", current_period_end: "2027-03-28T15:15:47.000Z" });
    expect(unlocks(row, Date.parse("2027-03-20T16:00:00Z"))).toBe(true);
  });

  it("cancellation: access continues until the period ends, then stops", async () => {
    const { repo, history } = await replayInOrder();
    expect(history.get(C.sub)).toEqual([
      { status: "active", price: MONTHLY, cancelAtPeriodEnd: false },
      { status: "active", price: MONTHLY, cancelAtPeriodEnd: true },
      { status: "canceled", price: MONTHLY, cancelAtPeriodEnd: true },
    ]);
    const row = repo.subscriptions.get(C.sub);
    expect(row?.ended_at).toBe("2026-12-28T15:15:47.000Z");
    expect(unlocks(row, Date.parse("2026-12-29T00:00:00Z"))).toBe(false);
  });

  it("failed payments: past_due keeps access through the grace window, then Stripe cancels and access ends", async () => {
    const { repo, history } = await replayInOrder();
    expect(history.get(D.sub)?.map((h) => h.status)).toEqual(["active", "past_due", "canceled"]);
    const failed = [...repo.invoices.values()].find((i) => i.stripe_subscription_id === D.sub && i.billing_reason === "subscription_cycle");
    expect(failed).toMatchObject({ status: "open", amount_paid: 0, user_id: D.user });
    const pastDue = { ...repo.subscriptions.get(D.sub)!, status: "past_due" };
    expect(unlocks(pastDue, Date.parse(pastDue.current_period_end!) + 3 * 86_400_000)).toBe(true);
    expect(unlocks(pastDue, Date.parse(pastDue.current_period_end!) + 8 * 86_400_000)).toBe(false);
    expect(unlocks(repo.subscriptions.get(D.sub), Date.parse("2027-01-29T00:00:00Z"))).toBe(false);
  });

  it("duplicate webhooks: redelivering every event changes nothing", async () => {
    const { stripe, repo } = await replayInOrder();
    const before = JSON.stringify({ subs: stable(repo.subscriptions.values()), inv: [...repo.invoices], ref: [...repo.refunds] });
    for (const e of delivered) {
      expect((await deliver(stripe, repo, e)).body).toMatchObject({ received: true, duplicate: true });
    }
    expect(JSON.stringify({ subs: stable(repo.subscriptions.values()), inv: [...repo.invoices], ref: [...repo.refunds] })).toBe(before);
    expect(repo.analytics.filter((e) => e.event === "subscribe_success")).toHaveLength(3);
  });

  it("out-of-order delivery converges on the same final state, because the Worker re-reads Stripe", async () => {
    const { repo: inOrder } = await replayInOrder();
    const stripe = new SnapshotStripe(EVENTS);
    stripe.seeAll(EVENTS); // Stripe's current state when the late events arrive
    const repo = new FakeRepo();
    const shuffled = [...delivered].sort((a, b) => (a.id < b.id ? 1 : -1)); // deterministic, unrelated to time
    for (const e of shuffled) expect((await deliver(stripe, repo, e)).status).toBe(200);
    expect(stable(repo.subscriptions.values())).toEqual(stable(inOrder.subscriptions.values()));
    const finalRow = (id: string) => {
      const last = [...EVENTS].reverse().find((e) => e.data.object.id === id)!.data.object as unknown as Stripe.Subscription;
      const { synced_at: _s, ...row } = subscriptionToRow(last, repo.subscriptions.get(id)!.user_id, "");
      return row;
    };
    for (const r of [A, B, C, D]) expect(stable([repo.subscriptions.get(r.sub)!])[0]).toEqual(finalRow(r.sub));
  });
});
