/**
 * Data access for the Worker.
 *
 * Routes depend on the `Repo` interface (domain operations), not on SQL or
 * PostgREST details, so they can be unit-tested against an in-memory fake. The
 * production implementation talks to Supabase PostgREST with the service_role
 * key — which never leaves the Worker — except for `isAdmin`, which forwards
 * the caller's own JWT so Postgres evaluates is_admin() (an app_admins row and
 * this sign-in session unlocked by the PIN and an emailed code) for that exact session.
 *
 * The SQL behind these calls (RLS, entitlement, idempotency, the admin unlock) is
 * verified in packages/core/test/manga-platform.rls.test.ts and admin-unlock.rls.test.ts.
 */
import type { SupabaseConfig } from "./config";
import { serviceKeyHeaders } from "./target";

export interface ManifestPageSource {
  id: string;
  position: number;
  is_spread: boolean;
  alt_text: string | null;
  asset_id: string;
  r2_key: string;
  content_type: string;
  width: number | null;
  height: number | null;
}

export interface ChapterRow {
  id: string;
  series_id: string;
  volume_id: string | null;
  arc_id: string | null;
  number: number | string;
  slug: string;
  title: string;
  summary: string | null;
  synopsis: string | null;
  cover_asset_id: string | null;
  status: "draft" | "published" | "archived";
  publish_at: string | null;
  access_level: "free" | "premium";
  free_from: string | null;
  preview_pages: number;
  mature: boolean;
  content_warning: string | null;
  reading_direction: "rtl" | "ltr" | null;
  view_mode: "vertical" | "paged" | null;
  amazon_url: string | null;
  featured: boolean;
  announce: boolean;
  page_count: number;
}

export interface ManifestSource {
  chapter: ChapterRow;
  series: {
    slug: string;
    title: string;
    default_reading_direction: "rtl" | "ltr";
    default_view_mode: "vertical" | "paged";
  } | null;
  pages: ManifestPageSource[];
  prev: { slug: string; title: string; number: number | string } | null;
  next: { slug: string; title: string; number: number | string } | null;
}

/** Premium granted outside Stripe (public.access_grants.kind). */
export type GrantKind = "complimentary" | "gift" | "founding_member" | "substack_migration";

/** The longest grant in force for a reader (public.active_access_grant). ends_at null = no end. */
export interface ActiveGrant {
  kind: GrantKind;
  ends_at: string | null;
}

export interface ReaderAccountRow {
  user_id: string;
  email_verified_at: string | null;
  verified_email: string | null;
}

export interface SubscriptionRow {
  stripe_subscription_id: string;
  user_id: string;
  stripe_customer_id: string;
  livemode: boolean;
  status: string;
  price_id: string | null;
  product_id: string | null;
  unit_amount: number | null;
  currency: string | null;
  billing_interval: string | null;
  interval_count: number | null;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  cancel_at: string | null;
  canceled_at: string | null;
  ended_at: string | null;
  trial_end: string | null;
  stripe_created_at: string | null;
  synced_at: string;
}

export interface InvoiceRow {
  stripe_invoice_id: string;
  user_id: string | null;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  livemode: boolean;
  status: string | null;
  billing_reason: string | null;
  currency: string;
  amount_due: number;
  amount_paid: number;
  total: number;
  tax: number | null;
  period_start: string | null;
  period_end: string | null;
  paid_at: string | null;
  hosted_invoice_url: string | null;
  stripe_created_at: string | null;
  /** The buyer's billing-address country on the invoice (ISO alpha-2), when Stripe provides it. */
  billing_country: string | null;
  /** Set when a person should look at this invoice (e.g. 'billing_country_not_offered'). */
  review_reason: string | null;
}

export interface MoneyEventRow {
  id: string;
  stripe_charge_id: string | null;
  stripe_customer_id: string | null;
  user_id: string | null;
  livemode: boolean;
  amount: number;
  currency: string;
  status: string | null;
  reason: string | null;
  stripe_created_at: string | null;
}

export interface MediaAssetRow {
  id: string;
  /** 'blog': images of blog posts (public while a published post uses them, see media_public_asset). */
  kind: "cover" | "page" | "artwork" | "blog";
  r2_key: string;
  content_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  sha256: string | null;
  original_filename: string | null;
  created_by: string | null;
  created_at?: string;
}

export interface AnalyticsEventRow {
  event: string;
  chapter_id: string | null;
  page: number | null;
  visitor_id: string | null;
  user_id: string | null;
  cta: string | null;
  referrer_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  country: string | null;
}

/** Thrown for database failures; `code` is the Postgres SQLSTATE when known. */
export class DbError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
  }
}

/**
 * The answer of an admin unlock step (20261205130000_admin_unlock.sql). `result`
 * is "ok" or the reason it failed; the other fields depend on it.
 */
export interface AdminStep {
  result: string;
  attempts_left?: number;
  locked_until?: string;
  retry_after?: number;
  expires_at?: string;
  unlocked_until?: string;
  ended?: boolean;
}
export type AdminCodePurpose = "unlock" | "setup";

export interface Repo {
  isAdmin(userJwt: string): Promise<boolean>;

  // Admin unlock: the PIN, then a code emailed to the admin mailbox. Only hashes of codes reach the database.
  adminUnlockStart(userId: string, sessionId: string, pin: string, codeHash: string): Promise<AdminStep>;
  adminSetupStart(userId: string, sessionId: string, codeHash: string): Promise<AdminStep>;
  adminCodeRedeem(userId: string, sessionId: string, purpose: AdminCodePurpose, codeHash: string, newPin: string | null): Promise<AdminStep>;
  adminPinChange(userId: string, sessionId: string, currentPin: string, newPin: string): Promise<AdminStep>;
  adminSessionEnd(userId: string, sessionId: string): Promise<AdminStep>;

  getSetting<T>(key: string): Promise<T | null>;
  getManifestSource(slug: string): Promise<ManifestSource | null>;
  hasPremiumAccess(userId: string, livemode: boolean, graceDays: number): Promise<boolean>;
  getActiveGrant(userId: string): Promise<ActiveGrant | null>;
  getReaderAccount(userId: string): Promise<ReaderAccountRow | null>;

  // Email verification
  countRecentVerificationTokens(userId: string, sinceIso: string): Promise<{ count: number; latest: string | null }>;
  insertVerificationToken(row: { token_hash: string; user_id: string; email: string; expires_at: string }): Promise<void>;
  /** Spends a verification token, only for the account that requested it. */
  consumeVerificationToken(tokenHash: string, userId: string): Promise<{ ok: boolean; reason?: string; user_id?: string; email?: string }>;
  purgeVerificationTokens(olderThanIso: string): Promise<void>;

  // Billing mirror
  getBillingCustomer(userId: string, livemode: boolean): Promise<string | null>;
  getUserIdForCustomer(customerId: string): Promise<string | null>;
  insertBillingCustomer(userId: string, livemode: boolean, customerId: string): Promise<void>;
  getSubscriptionsForUser(userId: string, livemode: boolean): Promise<SubscriptionRow[]>;
  upsertSubscription(row: SubscriptionRow): Promise<void>;
  upsertInvoice(row: InvoiceRow): Promise<void>;
  upsertRefund(row: MoneyEventRow): Promise<void>;
  upsertDispute(row: MoneyEventRow): Promise<void>;
  listSubscriptionsToReconcile(livemode: boolean, syncedBeforeIso: string, limit: number): Promise<string[]>;
  stripeEventBegin(id: string, type: string, livemode: boolean, createdIso: string | null): Promise<boolean>;
  stripeEventFinish(id: string, error: string | null): Promise<void>;

  // Media
  insertMediaAsset(row: MediaAssetRow): Promise<MediaAssetRow>;
  getMediaAsset(id: string): Promise<MediaAssetRow | null>;
  getMediaAssets(ids: string[]): Promise<MediaAssetRow[]>;
  deleteMediaAsset(id: string): Promise<void>;
  mediaPublicAsset(id: string): Promise<{ r2_key: string; content_type: string } | null>;

  // Analytics
  insertAnalyticsEvent(row: AnalyticsEventRow): Promise<void>;
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

/**
 * Everything the Worker may reach through PostgREST with the service key, and
 * nothing else. The key bypasses RLS, so this list is what stands between a bug
 * (or a crafted request) and the TCG tables, which the Worker never needs.
 * apps/edge/test/db-scope.test.ts checks it against this file and the manga
 * migration: every name must be a manga object, never a TCG or site table.
 */
export const WORKER_TABLES: ReadonlySet<string> = new Set([
  "analytics_events", "billing_customers", "billing_disputes", "billing_invoices", "billing_refunds",
  "email_verification_tokens", "media_assets", "reader_accounts", "site_settings", "subscriptions",
]);
export const WORKER_RPCS: ReadonlySet<string> = new Set([
  "active_access_grant", "admin_code_redeem", "admin_pin_change", "admin_session_end", "admin_setup_start",
  "admin_unlock_start", "consume_email_verification", "has_premium_access", "is_admin",
  "manga_manifest_source", "media_public_asset", "stripe_event_begin", "stripe_event_finish",
]);

/** Throws unless `path` names an allow-listed table or function. */
export function assertWorkerScope(path: string): void {
  const rpc = /^rpc\/([a-z_0-9]+)(?:[?#]|$)/.exec(path);
  const table = rpc ? null : /^([a-z_0-9]+)(?:[?#]|$)/.exec(path);
  const ok = rpc ? WORKER_RPCS.has(rpc[1]!) : table ? WORKER_TABLES.has(table[1]!) : false;
  if (!ok) throw new DbError(403, "worker_scope", "outside the Worker's database scope");
}

/** Request headers: the caller's own session, or the service key (target.ts). */
export function postgrestHeaders(cfg: Pick<SupabaseConfig, "anonKey" | "serviceRoleKey">, userJwt?: string): Record<string, string> {
  return userJwt ? { apikey: cfg.anonKey, Authorization: `Bearer ${userJwt}` } : serviceKeyHeaders(cfg.serviceRoleKey);
}

/** Minimal PostgREST client over fetch (works in Workers and Node). */
export class PostgrestClient {
  constructor(
    private readonly cfg: SupabaseConfig,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async request<T>(
    method: Method,
    path: string,
    body?: unknown,
    opts: { userJwt?: string; prefer?: string } = {},
  ): Promise<T> {
    assertWorkerScope(path);
    const headers: Record<string, string> = {
      ...postgrestHeaders(this.cfg, opts.userJwt),
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.prefer) headers["Prefer"] = opts.prefer;
    const res = await this.fetchImpl(`${this.cfg.url}/rest/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      let code: string | null = null;
      let message = `PostgREST ${res.status}`;
      try {
        const err = JSON.parse(text) as { code?: string; message?: string };
        code = err.code ?? null;
        message = err.message ?? message;
      } catch {
        /* non-JSON error body */
      }
      throw new DbError(res.status, code, message);
    }
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  rpc<T>(fn: string, args: Record<string, unknown>, opts: { userJwt?: string } = {}): Promise<T> {
    return this.request<T>("POST", `rpc/${fn}`, args, opts);
  }
}

const enc = encodeURIComponent;

export class SupabaseRepo implements Repo {
  private readonly pg: PostgrestClient;

  constructor(cfg: SupabaseConfig, fetchImpl?: typeof fetch) {
    this.pg = new PostgrestClient(cfg, fetchImpl);
  }

  async isAdmin(userJwt: string): Promise<boolean> {
    try {
      return (await this.pg.rpc<boolean>("is_admin", {}, { userJwt })) === true;
    } catch (e) {
      if (e instanceof DbError && (e.status === 401 || e.status === 403)) return false;
      throw e;
    }
  }

  adminUnlockStart(userId: string, sessionId: string, pin: string, codeHash: string): Promise<AdminStep> {
    return this.pg.rpc<AdminStep>("admin_unlock_start",
      { p_user: userId, p_session: sessionId, p_pin: pin, p_code_hash: codeHash });
  }

  adminSetupStart(userId: string, sessionId: string, codeHash: string): Promise<AdminStep> {
    return this.pg.rpc<AdminStep>("admin_setup_start", { p_user: userId, p_session: sessionId, p_code_hash: codeHash });
  }

  adminCodeRedeem(userId: string, sessionId: string, purpose: AdminCodePurpose, codeHash: string, newPin: string | null): Promise<AdminStep> {
    return this.pg.rpc<AdminStep>("admin_code_redeem",
      { p_user: userId, p_session: sessionId, p_purpose: purpose, p_code_hash: codeHash, p_new_pin: newPin });
  }

  adminPinChange(userId: string, sessionId: string, currentPin: string, newPin: string): Promise<AdminStep> {
    return this.pg.rpc<AdminStep>("admin_pin_change",
      { p_user: userId, p_session: sessionId, p_current: currentPin, p_new: newPin });
  }

  adminSessionEnd(userId: string, sessionId: string): Promise<AdminStep> {
    return this.pg.rpc<AdminStep>("admin_session_end", { p_user: userId, p_session: sessionId });
  }

  async getSetting<T>(key: string): Promise<T | null> {
    const rows = await this.pg.request<Array<{ value: T }>>(
      "GET", `site_settings?select=value&key=eq.${enc(key)}&limit=1`);
    return rows[0]?.value ?? null;
  }

  getManifestSource(slug: string): Promise<ManifestSource | null> {
    return this.pg.rpc<ManifestSource | null>("manga_manifest_source", { p_slug: slug });
  }

  async hasPremiumAccess(userId: string, livemode: boolean, graceDays: number): Promise<boolean> {
    return (await this.pg.rpc<boolean>("has_premium_access",
      { p_user: userId, p_livemode: livemode, p_grace_days: graceDays })) === true;
  }

  async getActiveGrant(userId: string): Promise<ActiveGrant | null> {
    const rows = await this.pg.rpc<ActiveGrant[]>("active_access_grant", { p_user: userId });
    return rows[0] ?? null;
  }

  async getReaderAccount(userId: string): Promise<ReaderAccountRow | null> {
    const rows = await this.pg.request<ReaderAccountRow[]>(
      "GET", `reader_accounts?select=user_id,email_verified_at,verified_email&user_id=eq.${enc(userId)}&limit=1`);
    return rows[0] ?? null;
  }

  async countRecentVerificationTokens(userId: string, sinceIso: string) {
    const rows = await this.pg.request<Array<{ created_at: string }>>(
      "GET",
      `email_verification_tokens?select=created_at&user_id=eq.${enc(userId)}` +
        `&created_at=gte.${enc(sinceIso)}&order=created_at.desc&limit=50`);
    return { count: rows.length, latest: rows[0]?.created_at ?? null };
  }

  async insertVerificationToken(row: { token_hash: string; user_id: string; email: string; expires_at: string }) {
    await this.pg.request("POST", "email_verification_tokens", row, { prefer: "return=minimal" });
  }

  consumeVerificationToken(tokenHash: string, userId: string) {
    return this.pg.rpc<{ ok: boolean; reason?: string; user_id?: string; email?: string }>(
      "consume_email_verification", { p_token_hash: tokenHash, p_user_id: userId });
  }

  async purgeVerificationTokens(olderThanIso: string) {
    await this.pg.request("DELETE", `email_verification_tokens?created_at=lt.${enc(olderThanIso)}`,
      undefined, { prefer: "return=minimal" });
  }

  async getBillingCustomer(userId: string, livemode: boolean) {
    const rows = await this.pg.request<Array<{ stripe_customer_id: string }>>(
      "GET", `billing_customers?select=stripe_customer_id&user_id=eq.${enc(userId)}&livemode=eq.${livemode}&limit=1`);
    return rows[0]?.stripe_customer_id ?? null;
  }

  async getUserIdForCustomer(customerId: string) {
    const rows = await this.pg.request<Array<{ user_id: string }>>(
      "GET", `billing_customers?select=user_id&stripe_customer_id=eq.${enc(customerId)}&limit=1`);
    return rows[0]?.user_id ?? null;
  }

  async insertBillingCustomer(userId: string, livemode: boolean, customerId: string) {
    await this.pg.request("POST", "billing_customers?on_conflict=user_id,livemode",
      { user_id: userId, livemode, stripe_customer_id: customerId },
      { prefer: "return=minimal,resolution=ignore-duplicates" });
  }

  getSubscriptionsForUser(userId: string, livemode: boolean) {
    return this.pg.request<SubscriptionRow[]>(
      "GET", `subscriptions?select=*&user_id=eq.${enc(userId)}&livemode=eq.${livemode}&order=updated_at.desc`);
  }

  async upsertSubscription(row: SubscriptionRow) {
    await this.pg.request("POST", "subscriptions?on_conflict=stripe_subscription_id", row,
      { prefer: "return=minimal,resolution=merge-duplicates" });
  }

  async upsertInvoice(row: InvoiceRow) {
    await this.pg.request("POST", "billing_invoices?on_conflict=stripe_invoice_id", row,
      { prefer: "return=minimal,resolution=merge-duplicates" });
  }

  async upsertRefund(row: MoneyEventRow) {
    const { id, ...rest } = row;
    await this.pg.request("POST", "billing_refunds?on_conflict=stripe_refund_id",
      { stripe_refund_id: id, ...rest }, { prefer: "return=minimal,resolution=merge-duplicates" });
  }

  async upsertDispute(row: MoneyEventRow) {
    const { id, ...rest } = row;
    await this.pg.request("POST", "billing_disputes?on_conflict=stripe_dispute_id",
      { stripe_dispute_id: id, ...rest }, { prefer: "return=minimal,resolution=merge-duplicates" });
  }

  async listSubscriptionsToReconcile(livemode: boolean, syncedBeforeIso: string, limit: number) {
    const rows = await this.pg.request<Array<{ stripe_subscription_id: string }>>(
      "GET",
      `subscriptions?select=stripe_subscription_id&livemode=eq.${livemode}` +
        `&status=in.(active,trialing,past_due,incomplete,unpaid,paused)` +
        `&synced_at=lt.${enc(syncedBeforeIso)}&order=synced_at.asc&limit=${limit}`);
    return rows.map((r) => r.stripe_subscription_id);
  }

  async stripeEventBegin(id: string, type: string, livemode: boolean, createdIso: string | null) {
    return (await this.pg.rpc<boolean>("stripe_event_begin",
      { p_event_id: id, p_type: type, p_livemode: livemode, p_created: createdIso })) === true;
  }

  async stripeEventFinish(id: string, error: string | null) {
    await this.pg.rpc("stripe_event_finish", { p_event_id: id, p_error: error });
  }

  async insertMediaAsset(row: MediaAssetRow) {
    const rows = await this.pg.request<MediaAssetRow[]>("POST", "media_assets", row,
      { prefer: "return=representation" });
    return rows[0] ?? row;
  }

  async getMediaAsset(id: string) {
    const rows = await this.pg.request<MediaAssetRow[]>("GET", `media_assets?select=*&id=eq.${enc(id)}&limit=1`);
    return rows[0] ?? null;
  }

  async getMediaAssets(ids: string[]) {
    if (ids.length === 0) return [];
    return this.pg.request<MediaAssetRow[]>(
      "GET", `media_assets?select=*&id=in.(${ids.map(enc).join(",")})`);
  }

  async deleteMediaAsset(id: string) {
    await this.pg.request("DELETE", `media_assets?id=eq.${enc(id)}`, undefined, { prefer: "return=minimal" });
  }

  mediaPublicAsset(id: string) {
    return this.pg.rpc<{ r2_key: string; content_type: string } | null>("media_public_asset", { p_asset_id: id });
  }

  async insertAnalyticsEvent(row: AnalyticsEventRow) {
    await this.pg.request("POST", "analytics_events", row, { prefer: "return=minimal" });
  }
}
