/** Small shared UI pieces for the manga platform pages (styles: platform.css). */
import "./platform.css";
import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./auth";

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success" | "warn"; children: ReactNode }) {
  return (
    <div className={`pf-notice pf-notice--${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="pf-loading" role="status" aria-live="polite">
      <span className="pf-loading__dot" aria-hidden="true" />
      {label}
    </div>
  );
}

export function Badge({ tone, children }: { tone: "free" | "premium" | "new" | "mature" | "draft" | "scheduled" | "neutral"; children: ReactNode }) {
  return <span className={`pf-badge pf-badge--${tone}`}>{children}</span>;
}

/** Renders children only for a signed-in reader; otherwise sends them to sign in and back. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { ready, user, configured } = useAuth();
  const location = useLocation();
  if (!configured) return <Notice kind="warn">Accounts aren't available in this build.</Notice>;
  if (!ready) return <Loading />;
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/account/login?next=${next}`} replace />;
  }
  return <>{children}</>;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : dateFmt.format(d);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : dateTimeFmt.format(d);
}

/** "Chapter 3" / "Chapter 3.5" from numeric(7,2) values like "3.00". */
export function chapterLabel(n: number | string): string {
  const v = Number(n);
  return `Chapter ${Number.isInteger(v) ? v : v.toString()}`;
}

/** Formats minor units for display (e.g. 499, "usd" → "$4.99"). */
export function formatMoney(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** A chapter is "new" for 7 days after release. */
export function isNew(publishAt: string | null, now = Date.now()): boolean {
  if (!publishAt) return false;
  const t = Date.parse(publishAt);
  return t <= now && now - t < 7 * 24 * 60 * 60 * 1000;
}
