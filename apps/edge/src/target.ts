/**
 * Which Supabase project may this process talk to?
 *
 * The one hosted project in use today is PRODUCTION: it is shared with the live
 * TCG beta and holds real players (docs/unified-accounts.md). Development and
 * staging must never reach it by accident, so outside production a hosted
 * project is accepted only when it is DECLARED and PROVABLY NOT PRODUCTION:
 *
 *   SUPABASE_PROJECT_REF             the project this deployment is meant for;
 *   PRODUCTION_SUPABASE_PROJECT_REF  the production project's ref.
 *
 * Project refs are identifiers, not secrets (they are in every public URL), the
 * same convention as the GitHub preview workflows. A missing ref is never
 * permission to continue: it fails closed. A local Supabase (localhost) needs
 * neither. In production the URL must be the declared project too, so a
 * production deploy can't be pointed at staging either.
 *
 * Legacy Supabase keys are JWTs that name their project (`ref` claim): a key
 * from another project is refused too. New `sb_…` keys are opaque, so for those
 * the URL check is the guard.
 *
 * Pure and dependency-free: the Worker uses it in loadConfig, and Node scripts
 * import this file directly (Node strips the types).
 */

export type TargetEnvironment = "development" | "staging" | "production";

export interface SupabaseTarget {
  environment: TargetEnvironment;
  url: string;
  /** Keys to cross-check: legacy JWT keys must belong to the URL's project. */
  keys?: Array<string | null | undefined>;
  declaredRef?: string | null;
  productionRef?: string | null;
}

export type TargetCheck =
  | { ok: true; ref: string; local: boolean }
  | { ok: false; problem: string };

const HOSTED = /^https:\/\/([a-z0-9]+)\.supabase\.(?:co|in|net)$/;
const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/;

/** The project ref of a hosted Supabase URL, "local" for a local stack, else null. */
export function supabaseRefFromUrl(url: string): string | null {
  const u = url.trim().replace(/\/+$/, "");
  if (LOCAL.test(u)) return "local";
  return HOSTED.exec(u)?.[1] ?? null;
}

/** The claims of a legacy Supabase JWT key (not verified: only used to refuse), else null. */
export function legacyKeyClaims(key: string): { ref?: string; role?: string } | null {
  const parts = key.trim().split(".");
  if (parts.length !== 3 || !parts[0]!.startsWith("eyJ")) return null;
  try {
    const b64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))) as Record<string, unknown>;
    return {
      ref: typeof json.ref === "string" ? json.ref : undefined,
      role: typeof json.role === "string" ? json.role : undefined,
    };
  } catch {
    return null;
  }
}

const clean = (v: string | null | undefined) => (v ?? "").trim() || null;

export function checkSupabaseTarget(t: SupabaseTarget): TargetCheck {
  const ref = supabaseRefFromUrl(t.url);
  const declared = clean(t.declaredRef);
  const production = clean(t.productionRef);
  if (ref === null) {
    return { ok: false, problem: "SUPABASE_URL must be https://<project-ref>.supabase.co (or a local http://127.0.0.1:<port>)" };
  }

  if (ref === "local") {
    if (t.environment === "production") return { ok: false, problem: "production can't use a local Supabase" };
    return { ok: true, ref, local: true };
  }

  for (const key of t.keys ?? []) {
    const keyRef = key ? legacyKeyClaims(key)?.ref : undefined;
    if (keyRef !== undefined && keyRef !== ref) {
      return { ok: false, problem: "a Supabase key belongs to a different project than SUPABASE_URL" };
    }
  }

  if (!declared) {
    return { ok: false, problem: "SUPABASE_PROJECT_REF must name the project SUPABASE_URL points at (fail closed)" };
  }
  if (declared !== ref) {
    return { ok: false, problem: "SUPABASE_URL is not the project named in SUPABASE_PROJECT_REF" };
  }
  if (t.environment === "production") {
    if (production && production !== ref) {
      return { ok: false, problem: "production must use PRODUCTION_SUPABASE_PROJECT_REF" };
    }
    return { ok: true, ref, local: false };
  }
  if (!production) {
    return {
      ok: false,
      problem: `${t.environment} needs PRODUCTION_SUPABASE_PROJECT_REF to prove it is not production (fail closed)`,
    };
  }
  if (ref === production) {
    return { ok: false, problem: `${t.environment} must never use the production Supabase project` };
  }
  return { ok: true, ref, local: false };
}

/**
 * Headers for a server-side request made with the service key. Legacy keys are
 * JWTs and go in both headers. New secret keys (sb_secret_…) are not JWTs, and
 * Supabase wants them in `apikey` only, never as a Bearer token.
 */
export function serviceKeyHeaders(key: string): Record<string, string> {
  return /^sb_secret_/.test(key) ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}
