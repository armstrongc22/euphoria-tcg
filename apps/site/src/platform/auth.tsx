/**
 * Session + account state for the manga platform.
 *
 * Uses the SAME Supabase client and session as the TCG beta (one EUPHORIA
 * account across the site and /beta/). `me` comes from the Worker, which is the
 * authority for verification, premium and admin status.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { api, ApiError } from "./api";
import type { Me } from "./types";

export interface AuthState {
  /** False until the stored session has been read. */
  ready: boolean;
  /** Supabase is configured for this build. */
  configured: boolean;
  session: Session | null;
  user: User | null;
  me: Me | null;
  meError: string | null;
  /** ApiError code of the last failed refresh (e.g. "platform_unavailable"), else null. */
  meErrorCode: string | null;
  meLoading: boolean;
  refreshMe: () => Promise<Me | null>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = getSupabaseClient();
  const [ready, setReady] = useState(client === null);
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [meError, setMeError] = useState<string | null>(null);
  const [meErrorCode, setMeErrorCode] = useState<string | null>(null);
  const [meLoading, setMeLoading] = useState(false);

  useEffect(() => {
    if (!client) return;
    let alive = true;
    void client.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setSession(data.session);
      setReady(true);
    });
    const { data: sub } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setReady(true);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [client]);

  const userId = session?.user.id ?? null;
  // A new token (refresh, a new sign-in session) must refresh admin state even for the same user.
  const tokenKey = session?.access_token ?? null;

  const refreshMe = useCallback(async (): Promise<Me | null> => {
    if (!userId) {
      setMe(null);
      setMeError(null);
      setMeErrorCode(null);
      return null;
    }
    setMeLoading(true);
    try {
      const next = await api.me();
      setMe(next);
      setMeError(null);
      setMeErrorCode(null);
      return next;
    } catch (e) {
      // Keep the last good state through transient failures (e.g. polling
      // after checkout); only an authentication failure clears it.
      if (e instanceof ApiError && e.status === 401) setMe(null);
      setMeError(e instanceof ApiError ? e.message : "Couldn't load your account.");
      setMeErrorCode(e instanceof ApiError ? e.code : "error");
      return null;
    } finally {
      setMeLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refreshMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, tokenKey === null]);

  const signOut = useCallback(async () => {
    await client?.auth.signOut();
    setMe(null);
  }, [client]);

  const value = useMemo<AuthState>(
    () => ({
      ready,
      configured: client !== null,
      session,
      user: session?.user ?? null,
      me,
      meError,
      meErrorCode,
      meLoading,
      refreshMe,
      signOut,
    }),
    [ready, client, session, me, meError, meErrorCode, meLoading, refreshMe, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Account state; throws if used outside <AuthProvider>. */
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/** Like useAuth but null outside the provider (shared chrome such as the nav). */
export function useAuthOptional(): AuthState | null {
  return useContext(AuthContext);
}

/** Safe in-app return path from ?next= (same-origin paths only). */
export function safeNext(raw: string | null, fallback = "/account"): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  return raw;
}
