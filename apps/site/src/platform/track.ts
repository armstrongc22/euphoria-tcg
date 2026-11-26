/**
 * Funnel analytics: every event goes to GA4 (existing gtag) AND to the
 * first-party /api/events ingest the admin dashboard reads. Fire-and-forget;
 * analytics must never break reading or checkout.
 */
import { apiFetch } from "./api";

export type TrackEvent = "chapter_open" | "chapter_complete" | "paywall_view" | "cta_click" | "signup";
export type TrackCta = "amazon" | "subscribe" | "kickstarter" | "founder_list" | "shop";

const VISITOR_KEY = "eu.visitor";
const UTM_KEY = "eu.utm";

function storage(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Anonymous, random, first-party visitor id (unique-reader counts). */
export function visitorId(): string | null {
  const s = storage("local");
  try {
    let id = s?.getItem(VISITOR_KEY) ?? null;
    if (!id && typeof crypto !== "undefined" && "randomUUID" in crypto) {
      id = crypto.randomUUID();
      s?.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

interface Utm {
  source?: string;
  medium?: string;
  campaign?: string;
  referrer?: string;
}

/** Captures UTM params + external referrer once per browser session (first touch). */
export function captureAttribution(): void {
  const s = storage("session");
  try {
    if (!s || s.getItem(UTM_KEY)) return;
    const q = new URLSearchParams(window.location.search);
    const utm: Utm = {
      source: q.get("utm_source") ?? undefined,
      medium: q.get("utm_medium") ?? undefined,
      campaign: q.get("utm_campaign") ?? undefined,
      referrer: document.referrer || undefined,
    };
    s.setItem(UTM_KEY, JSON.stringify(utm));
  } catch {
    /* analytics is best-effort */
  }
}

function attribution(): Utm {
  try {
    return JSON.parse(storage("session")?.getItem(UTM_KEY) ?? "{}") as Utm;
  } catch {
    return {};
  }
}

export function track(event: TrackEvent, data: { chapterId?: string; page?: number; cta?: TrackCta } = {}): void {
  try {
    window.gtag?.("event", data.cta ? `cta_${data.cta}` : event, {
      chapter_id: data.chapterId,
      page_number: data.page,
    });
  } catch {
    /* ignore */
  }
  const a = attribution();
  void apiFetch("/api/events", {
    body: {
      event,
      chapterId: data.chapterId,
      page: data.page,
      cta: data.cta,
      visitorId: visitorId(),
      referrer: a.referrer,
      utm: { source: a.source, medium: a.medium, campaign: a.campaign },
    },
    keepalive: true,
  }).catch(() => undefined);
}
