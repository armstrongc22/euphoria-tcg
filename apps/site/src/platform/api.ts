/**
 * Client for the same-origin manga platform Worker (/api/*).
 *
 * Authorization is the reader's own Supabase access token. The Worker
 * re-verifies it and decides everything (entitlement, admin, checkout
 * eligibility) server-side; nothing returned here is trusted for access
 * control by the browser beyond display.
 */
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import type { Manifest, MediaAsset, Me, Plan } from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The rest of the error body, e.g. { attemptsLeft } or { retryAfter }. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Friendly copy for codes the UI commonly shows. */
const MESSAGES: Record<string, string> = {
  platform_unavailable: "The manga service isn't available right now. Please try again shortly.",
  not_configured: "This feature isn't switched on yet.",
  unauthorized: "Please sign in to continue.",
  rate_limited: "Too many requests. Please wait a minute and try again.",
};

export async function accessToken(): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}

interface ApiInit {
  method?: string;
  body?: unknown;
  /** Raw body (uploads). */
  raw?: BodyInit;
  headers?: Record<string, string>;
  /** Attach the session token when there is one (default true). */
  auth?: boolean;
  signal?: AbortSignal;
  keepalive?: boolean;
}

export async function apiFetch<T>(path: string, init: ApiInit = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...(init.headers ?? {}) };
  if (init.auth !== false) {
    const token = await accessToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }
  let body: BodyInit | undefined = init.raw;
  if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      signal: init.signal,
      keepalive: init.keepalive,
      credentials: "same-origin",
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "network", "Network error. Check your connection and try again.");
  }
  const type = res.headers.get("content-type") ?? "";
  // Without the Worker, the static host answers /api/* with the SPA's HTML.
  if (!type.includes("application/json")) {
    throw new ApiError(503, "platform_unavailable", MESSAGES["platform_unavailable"]!);
  }
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data["error"] === "string" ? data["error"] : "error";
    const message =
      typeof data["message"] === "string" ? data["message"] : MESSAGES[code] ?? "Something went wrong.";
    const { error: _error, message: _message, ...details } = data;
    throw new ApiError(res.status, code, message, details);
  }
  return data as T;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong.";
}

// ── Endpoints ────────────────────────────────────────────────────────────────

export const api = {
  me: () => apiFetch<Me>("/api/me"),
  sendVerification: () =>
    apiFetch<{ sent: boolean; alreadyVerified?: boolean }>("/api/account/verification", { method: "POST" }),
  // Sends the session: the Worker spends the token only for the signed-in account that asked for it.
  confirmVerification: (token: string) =>
    apiFetch<{ verified: true; email: string | null }>("/api/account/verification/confirm", {
      body: { token },
    }),
  checkout: (plan: Plan = "monthly") =>
    apiFetch<{ url: string; billingStartsAt?: string | null }>("/api/billing/checkout", { method: "POST", body: { plan } }),
  portal: () => apiFetch<{ url: string }>("/api/billing/portal", { method: "POST" }),
  syncBilling: () =>
    apiFetch<{ synced: boolean; premium: { active: boolean } }>("/api/billing/sync", { method: "POST" }),
  manifest: (slug: string, opts: { preview?: boolean; signal?: AbortSignal } = {}) =>
    apiFetch<Manifest>(
      `/api/chapters/${encodeURIComponent(slug)}/manifest${opts.preview ? "?preview=1" : ""}`,
      { signal: opts.signal },
    ),

  // Admin (server re-checks is_admin(): an admin whose session is unlocked by PIN + emailed code)
  adminStatus: () => apiFetch<{ isAdmin: boolean; adminCodes: boolean }>("/api/admin/status"),
  /** First time only: emails a code that lets this session choose the PIN. */
  adminSetupCode: () => apiFetch<AdminCodeSent>("/api/admin/setup/code", { method: "POST", body: {} }),
  adminSetupPin: (code: string, pin: string) => apiFetch<AdminUnlocked>("/api/admin/setup/pin", { body: { code, pin } }),
  /** The right PIN emails a code to the admin mailbox. */
  adminUnlockPin: (pin: string) => apiFetch<AdminCodeSent>("/api/admin/unlock/pin", { body: { pin } }),
  adminUnlockCode: (code: string) => apiFetch<AdminUnlocked>("/api/admin/unlock/code", { body: { code } }),
  adminChangePin: (currentPin: string, newPin: string) =>
    apiFetch<{ changed: true }>("/api/admin/pin", { body: { currentPin, newPin } }),
  adminLock: () => apiFetch<{ locked: true }>("/api/admin/lock", { method: "POST", body: {} }),
  uploadAsset: (
    file: Blob,
    meta: { kind: MediaAsset["kind"]; filename: string; width?: number; height?: number },
  ) => {
    const q = new URLSearchParams({ kind: meta.kind, filename: meta.filename });
    if (meta.width) q.set("width", String(meta.width));
    if (meta.height) q.set("height", String(meta.height));
    return apiFetch<{ asset: MediaAsset }>(`/api/admin/assets?${q.toString()}`, {
      method: "PUT",
      raw: file,
      headers: { "Content-Type": file.type },
    });
  },
  deleteAsset: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/admin/assets/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Can Premium be bought from where this visitor is? (Public; IP country.) */
  premiumAvailability: () => apiFetch<PremiumAvailability>("/api/premium/availability"),
  /** Read-only Stripe catalogue check: real prices vs the advertised labels. */
  adminBillingCheck: (fresh = false) => apiFetch<BillingCheck>(`/api/admin/billing-check${fresh ? "?fresh=1" : ""}`),
  adminMediaUrls: (assetIds: string[]) =>
    apiFetch<{ urls: Record<string, string> }>("/api/admin/media-urls", { body: { assetIds } }),
};

/** Public cover/artwork URL (served only if the database marks the asset public). */
export function publicMediaUrl(assetId: string | null | undefined): string | null {
  return assetId ? `/media/p/${assetId}` : null;
}

/** GET /api/admin/billing-check (apps/edge/src/billing/catalog.ts). */
/** A code went to the admin mailbox. */
export interface AdminCodeSent {
  sent: true;
  to: string | null;
  expiresAt: string | null;
}

export interface AdminUnlocked {
  unlocked: true;
  unlockedUntil: string | null;
}

export interface BillingCheck {
  ok: boolean;
  livemode: boolean;
  taxMode: "none" | "stripe_tax" | "managed_payments";
  plans: Array<{
    plan: "monthly" | "yearly";
    priceId: string;
    active: boolean | null;
    unitAmount: number | null;
    currency: string | null;
    interval: string | null;
    taxBehavior: string | null;
    label: string | null;
  }>;
  product: { id: string; name: string | null; active: boolean; taxCode: string | null } | null;
  problems: string[];
  notes: string[];
}

/** GET /api/premium/availability (apps/edge/src/routes/billing.ts). */
export interface PremiumAvailability {
  enabled: boolean;
  country: string | null;
  available: boolean;
  reason: "restricted" | "not_offered" | "unknown_country" | null;
  message: string | null;
}
