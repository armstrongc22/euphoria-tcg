/**
 * Supabase access-token verification for the Worker.
 *
 * Preferred path (Supabase's recommendation for edge servers): verify the JWT
 * locally against the project's JWKS (asymmetric ES256/RS256 signing keys).
 * Legacy HS256 projects publish no JWKS, so they verify with the JWT secret if
 * one is configured, and otherwise fall back to asking Supabase Auth
 * (GET /auth/v1/user) — slower, but authoritative.
 */
import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify, type JWTPayload } from "jose";
import type { SupabaseConfig } from "./config";
import { isUuid } from "./http";

export interface AuthUser {
  id: string;
  email: string | null;
  /** 'aal2' only after an MFA verification in this session. Admin access no longer uses it. */
  aal: "aal1" | "aal2";
  /**
   * This sign-in's Supabase session (the JWT's session_id claim). The admin
   * unlock (PIN + emailed code) is bound to it; null for tokens without one.
   */
  sessionId: string | null;
  isAnonymous: boolean;
  /** The raw access token, forwarded when Postgres must evaluate the session. */
  token: string;
}

export interface TokenVerifier {
  verify(token: string): Promise<AuthUser | null>;
}

export function userFromPayload(payload: JWTPayload, token: string): AuthUser | null {
  const sub = payload.sub;
  if (!isUuid(sub)) return null;
  if (payload["role"] !== "authenticated") return null;
  const email = typeof payload["email"] === "string" && payload["email"] !== "" ? (payload["email"] as string) : null;
  return {
    id: sub,
    email,
    // Supabase: "JWTs without an aal claim are at the aal1 level."
    aal: payload["aal"] === "aal2" ? "aal2" : "aal1",
    sessionId: isUuid(payload["session_id"]) ? (payload["session_id"] as string).toLowerCase() : null,
    isAnonymous: payload["is_anonymous"] === true,
    token,
  };
}

export class SupabaseTokenVerifier implements TokenVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly issuer: string;

  constructor(
    private readonly cfg: SupabaseConfig,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.issuer = `${cfg.url}/auth/v1`;
    this.jwks = createRemoteJWKSet(new URL(`${cfg.url}/auth/v1/.well-known/jwks.json`), {
      cacheMaxAge: 10 * 60 * 1000,
      cooldownDuration: 30 * 1000,
    });
  }

  async verify(token: string): Promise<AuthUser | null> {
    let alg: string | undefined;
    try {
      alg = decodeProtectedHeader(token).alg;
    } catch {
      return null;
    }
    const opts = { issuer: this.issuer, audience: "authenticated" };
    try {
      if (alg === "HS256") {
        if (this.cfg.jwtSecret) {
          const { payload } = await jwtVerify(token, new TextEncoder().encode(this.cfg.jwtSecret), {
            ...opts,
            algorithms: ["HS256"],
          });
          return userFromPayload(payload, token);
        }
        return await this.viaAuthServer(token);
      }
      const { payload } = await jwtVerify(token, this.jwks, { ...opts, algorithms: ["ES256", "RS256"] });
      return userFromPayload(payload, token);
    } catch {
      return null;
    }
  }

  private async viaAuthServer(token: string): Promise<AuthUser | null> {
    const res = await this.fetchImpl(`${this.cfg.url}/auth/v1/user`, {
      headers: { apikey: this.cfg.anonKey, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    // Supabase Auth has just validated this exact token, so its claims are trustworthy.
    return userFromPayload(decodeJwt(token), token);
  }
}
