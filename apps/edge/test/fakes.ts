/** In-memory fakes for Worker unit tests. SQL semantics are covered by the PGlite suite. */
import type Stripe from "stripe";
import { createApp, type AppDeps } from "../src/app";
import type { AuthUser, TokenVerifier } from "../src/auth";
import type { BillingProvider, CheckoutRequest } from "../src/billing/provider";
import { loadConfig, type Env } from "../src/config";
import type {
  ActiveGrant, AnalyticsEventRow, InvoiceRow, ManifestSource, MediaAssetRow, MoneyEventRow, ReaderAccountRow, Repo, SubscriptionRow,
} from "../src/db";
import { DbError } from "../src/db";
import { LogMailer, type MailMessage, type Mailer } from "../src/mailer";
import { MediaSigner, type MediaStore, type StoredObject } from "../src/media";
import { RateLimiter } from "../src/ratelimit";

export const USER = "11111111-1111-4111-8111-111111111111";
export const OTHER = "22222222-2222-4222-8222-222222222222";
export const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export class FakeRepo implements Repo {
  admins = new Set<string>([ADMIN]);
  settings = new Map<string, unknown>([["premium_enabled", true]]);
  manifests = new Map<string, ManifestSource>();
  entitled = new Set<string>();
  grants = new Map<string, ActiveGrant>();
  entitlementCalls: Array<{ userId: string; livemode: boolean; grace: number }> = [];
  accounts = new Map<string, ReaderAccountRow>();
  tokens: Array<{ token_hash: string; user_id: string; email: string; expires_at: string; created_at: string; used: boolean }> = [];
  customers: Array<{ user_id: string; livemode: boolean; customer: string }> = [];
  subscriptions = new Map<string, SubscriptionRow>();
  invoices = new Map<string, InvoiceRow>();
  refunds = new Map<string, MoneyEventRow>();
  disputes = new Map<string, MoneyEventRow>();
  events = new Map<string, { processed: boolean; attempts: number; error: string | null }>();
  assets = new Map<string, MediaAssetRow>();
  assetsInUse = new Set<string>();
  publicAssets = new Map<string, { r2_key: string; content_type: string }>();
  analytics: AnalyticsEventRow[] = [];
  failInsertMedia = false;
  now = () => new Date();

  async isAdmin(token: string) {
    // Fake tokens are "<userId>.<aal>"; admin requires aal2 like is_admin().
    const [id, aal] = token.split(".");
    return this.admins.has(id ?? "") && aal === "aal2";
  }
  async getSetting<T>(key: string) { return (this.settings.get(key) as T | undefined) ?? null; }
  async getManifestSource(slug: string) { return this.manifests.get(slug) ?? null; }
  async hasPremiumAccess(userId: string, livemode: boolean, grace: number) {
    this.entitlementCalls.push({ userId, livemode, grace });
    return this.entitled.has(userId);
  }
  async getActiveGrant(userId: string) { return this.grants.get(userId) ?? null; }
  async getReaderAccount(userId: string) { return this.accounts.get(userId) ?? null; }
  async countRecentVerificationTokens(userId: string, sinceIso: string) {
    const rows = this.tokens.filter((t) => t.user_id === userId && t.created_at >= sinceIso)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { count: rows.length, latest: rows[0]?.created_at ?? null };
  }
  async insertVerificationToken(row: { token_hash: string; user_id: string; email: string; expires_at: string }) {
    this.tokens.push({ ...row, created_at: this.now().toISOString(), used: false });
  }
  async consumeVerificationToken(hash: string, userId: string) {
    const t = this.tokens.find((x) => x.token_hash === hash && !x.used && x.expires_at > this.now().toISOString());
    if (t && t.user_id !== userId) return { ok: false, reason: "wrong_account" };
    if (!t) return { ok: false, reason: "invalid_or_expired" };
    t.used = true;
    this.accounts.set(t.user_id, { user_id: t.user_id, email_verified_at: this.now().toISOString(), verified_email: t.email });
    return { ok: true, user_id: t.user_id, email: t.email };
  }
  async purgeVerificationTokens() { /* no-op */ }
  async getBillingCustomer(userId: string, livemode: boolean) {
    return this.customers.find((c) => c.user_id === userId && c.livemode === livemode)?.customer ?? null;
  }
  async getUserIdForCustomer(customerId: string) {
    return this.customers.find((c) => c.customer === customerId)?.user_id ?? null;
  }
  async insertBillingCustomer(userId: string, livemode: boolean, customer: string) {
    if (!this.customers.some((c) => c.user_id === userId && c.livemode === livemode)) {
      this.customers.push({ user_id: userId, livemode, customer });
    }
  }
  async getSubscriptionsForUser(userId: string, livemode: boolean) {
    return [...this.subscriptions.values()].filter((s) => s.user_id === userId && s.livemode === livemode);
  }
  async upsertSubscription(row: SubscriptionRow) { this.subscriptions.set(row.stripe_subscription_id, row); }
  async upsertInvoice(row: InvoiceRow) { this.invoices.set(row.stripe_invoice_id, row); }
  async upsertRefund(row: MoneyEventRow) { this.refunds.set(row.id, row); }
  async upsertDispute(row: MoneyEventRow) { this.disputes.set(row.id, row); }
  async listSubscriptionsToReconcile(livemode: boolean, before: string, limit: number) {
    return [...this.subscriptions.values()]
      .filter((s) => s.livemode === livemode && s.synced_at < before && s.status !== "canceled")
      .slice(0, limit).map((s) => s.stripe_subscription_id);
  }
  async stripeEventBegin(id: string) {
    const e = this.events.get(id);
    if (!e) { this.events.set(id, { processed: false, attempts: 1, error: null }); return true; }
    e.attempts++;
    return !e.processed;
  }
  async stripeEventFinish(id: string, error: string | null) {
    const e = this.events.get(id)!;
    e.processed = error === null;
    e.error = error;
  }
  async insertMediaAsset(row: MediaAssetRow) {
    if (this.failInsertMedia) throw new DbError(500, null, "boom");
    this.assets.set(row.id, row);
    return row;
  }
  async getMediaAsset(id: string) { return this.assets.get(id) ?? null; }
  async getMediaAssets(ids: string[]) { return ids.map((i) => this.assets.get(i)).filter((a): a is MediaAssetRow => !!a); }
  async deleteMediaAsset(id: string) {
    if (this.assetsInUse.has(id)) throw new DbError(409, "23503", "fk");
    this.assets.delete(id);
  }
  async mediaPublicAsset(id: string) { return this.publicAssets.get(id) ?? null; }
  async insertAnalyticsEvent(row: AnalyticsEventRow) { this.analytics.push(row); }
}

/** Optional per-user email overrides for fake tokens (null = account without email). */
export const fakeEmails = new Map<string, string | null>();

/** Tokens are "<userId>.<aal>" — the verifier is faked, never the policy. */
export class FakeVerifier implements TokenVerifier {
  async verify(token: string): Promise<AuthUser | null> {
    const [id, aal] = token.split(".");
    if (!id || (aal !== "aal1" && aal !== "aal2")) return null;
    const email = fakeEmails.has(id) ? fakeEmails.get(id)! : `${id.slice(0, 4)}@example.com`;
    return { id, aal, email, isAnonymous: false, token };
  }
}

export class FakeStore implements MediaStore {
  objects = new Map<string, { body: ArrayBuffer; contentType: string }>();
  async get(key: string): Promise<StoredObject | null> {
    const o = this.objects.get(key);
    return o ? { body: o.body, contentType: o.contentType, size: o.body.byteLength, etag: `"${key}"` } : null;
  }
  async put(key: string, body: ArrayBuffer, contentType: string) { this.objects.set(key, { body, contentType }); }
  async delete(key: string) { this.objects.delete(key); }
}

export class FakeBilling implements BillingProvider {
  customersCreated = 0;
  sessions: CheckoutRequest[] = [];
  subs = new Map<string, Stripe.Subscription>();
  invoices = new Map<string, Stripe.Invoice>();
  charges = new Map<string, Stripe.Charge>();
  nextEvent: Stripe.Event | null = null;
  /** When set, Checkout Session creation fails with this error (e.g. Managed Payments not enabled). */
  checkoutError: Error | null = null;
  constructor(readonly livemode = false) {}
  async createCustomer() { this.customersCreated++; return `cus_${this.customersCreated}`; }
  async createCheckoutSession(req: CheckoutRequest) {
    this.sessions.push(req);
    if (this.checkoutError) throw this.checkoutError;
    return { id: "cs_1", url: "https://checkout.stripe.test/cs_1" };
  }
  async createPortalSession(customerId: string) { return `https://billing.stripe.test/${customerId}`; }
  async retrieveSubscription(id: string) {
    const s = this.subs.get(id);
    if (!s) throw new Error(`no sub ${id}`);
    return s;
  }
  async listCustomerSubscriptions(customerId: string) {
    return [...this.subs.values()].filter((s) => s.customer === customerId);
  }
  async retrieveInvoice(id: string) { return this.invoices.get(id)!; }
  async retrieveCharge(id: string) { return this.charges.get(id)!; }
  prices = new Map<string, Stripe.Price>();
  async retrievePrice(id: string) {
    const p = this.prices.get(id);
    if (!p) throw Object.assign(new Error(`No such price: ${id}`), { code: "resource_missing" });
    return p;
  }
  async constructEvent(_raw: string, sig: string) {
    if (sig !== "valid" || !this.nextEvent) throw new Error("bad signature");
    return this.nextEvent;
  }
}

export function fakeSubscription(over: Partial<Record<string, unknown>> = {}): Stripe.Subscription {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    livemode: false,
    metadata: {},
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    trial_end: null,
    created: now - 100,
    items: {
      object: "list",
      data: [{
        current_period_start: now - 100,
        current_period_end: now + 30 * 86400,
        price: { id: "price_1", unit_amount: 499, currency: "usd", product: "prod_1", recurring: { interval: "month", interval_count: 1 } },
      }],
    },
    ...over,
  } as unknown as Stripe.Subscription;
}

export class CapturingMailer implements Mailer {
  sent: MailMessage[] = [];
  async send(m: MailMessage) { this.sent.push(m); }
}

export const TEST_ENV: Env = {
  ENVIRONMENT: "development",
  PUBLIC_SITE_URL: "https://euphoria.test",
  SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_PROJECT_REF: "proj",
  PRODUCTION_SUPABASE_PROJECT_REF: "prodref",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  STRIPE_MODE: "test",
  STRIPE_SECRET_KEY: "sk_test_123",
  STRIPE_PRICE_ID: "price_123",
  STRIPE_WEBHOOK_SECRET: "whsec_123",
  MEDIA_SIGNING_KEY: "media-signing-secret-for-tests-0123456789",
  EMAIL_PROVIDER: "log",
};

export interface Harness {
  deps: AppDeps;
  repo: FakeRepo;
  store: FakeStore;
  billing: FakeBilling;
  mailer: CapturingMailer;
  signer: MediaSigner;
  clock: { now: number };
  call(method: string, path: string, opts?: { token?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string>; country?: string | null }): Promise<Response>;
}

export function harness(envOver: Partial<Env> = {}): Harness {
  const cfg = loadConfig({ ENVIRONMENT: "development", ...TEST_ENV, ...envOver });
  const repo = new FakeRepo();
  const store = new FakeStore();
  const billing = new FakeBilling(cfg.stripe?.livemode ?? false);
  const mailer = new CapturingMailer();
  const signer = new MediaSigner(cfg.mediaSigningKey!);
  const clock = { now: Date.parse("2026-12-01T12:00:00Z") };
  repo.now = () => new Date(clock.now);
  let seq = 0;
  const deps: AppDeps = {
    cfg,
    repo,
    verifier: new FakeVerifier(),
    store,
    signer,
    billing,
    mailer: cfg.email ? mailer : new LogMailer({ provider: "log", from: "x", replyTo: null, resendApiKey: null }),
    cache: null,
    limiter: new RateLimiter(),
    now: () => new Date(clock.now),
    randomBytes: (n) => new Uint8Array(n).map((_, i) => (i + ++seq) % 256),
  };
  const app = createApp(deps);
  return {
    deps, repo, store, billing, mailer, signer, clock,
    async call(method, path, opts = {}) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
      let body: BodyInit | undefined = opts.raw;
      if (opts.body !== undefined) {
        body = JSON.stringify(opts.body);
        headers["content-type"] ??= "application/json";
      }
      const waits: Promise<unknown>[] = [];
      const req = new Request(`https://euphoria.test${path}`, { method, headers, body });
      // Cloudflare's request.cf; the country defaults to US like most test readers.
      const country = opts.country === undefined ? "US" : opts.country;
      if (country !== null) Object.defineProperty(req, "cf", { value: { country } });
      const res = await app.fetch(req, (p) => waits.push(p));
      await Promise.all(waits);
      return res;
    },
  };
}

export const tok = (userId: string, aal: "aal1" | "aal2" = "aal1") => `${userId}.${aal}`;
