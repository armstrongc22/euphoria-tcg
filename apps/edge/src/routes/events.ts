/**
 * First-party analytics ingest (authoritative readership / funnel data).
 * GA4 still receives page views and events from the browser; this table is
 * what the admin dashboard trusts for chapter opens, completions, paywall
 * views and outbound CTA clicks. Writes are server-only (no client grants).
 */
import type { RequestContext } from "../app";
import { badRequest, isUuid, json, readJson } from "../http";

const EVENTS = new Set(["chapter_open", "chapter_complete", "paywall_view", "cta_click", "signup"]);
const CTAS = new Set(["amazon", "subscribe", "kickstarter", "founder_list", "shop"]);

interface Body {
  event?: unknown;
  chapterId?: unknown;
  page?: unknown;
  visitorId?: unknown;
  cta?: unknown;
  referrer?: unknown;
  utm?: { source?: unknown; medium?: unknown; campaign?: unknown };
}

const short = (v: unknown, max = 100): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null;

export function referrerHost(v: unknown, ownHost: string): string | null {
  if (typeof v !== "string" || v === "") return null;
  try {
    const host = new URL(v).hostname.toLowerCase();
    return host === ownHost ? null : host.slice(0, 200);
  } catch {
    return null;
  }
}

export async function ingest(ctx: RequestContext): Promise<Response> {
  ctx.rateLimit("events", 60, 60 * 1000);
  const body = await readJson<Body>(ctx.request, 4_096);
  const event = typeof body.event === "string" ? body.event : "";
  if (!EVENTS.has(event)) throw badRequest("invalid_event");
  const cta = typeof body.cta === "string" && CTAS.has(body.cta) ? body.cta : null;
  if (event === "cta_click" && cta === null) throw badRequest("invalid_cta");
  const page = Number.isInteger(body.page) && (body.page as number) >= 1 && (body.page as number) <= 1000
    ? (body.page as number) : null;
  const user = await ctx.user();

  ctx.waitUntil(
    ctx.repo().insertAnalyticsEvent({
      event,
      chapter_id: isUuid(body.chapterId) ? body.chapterId : null,
      page,
      visitor_id: isUuid(body.visitorId) ? body.visitorId : null,
      user_id: user && !user.isAnonymous ? user.id : null,
      cta,
      referrer_host: referrerHost(body.referrer, ctx.url.hostname),
      utm_source: short(body.utm?.source),
      utm_medium: short(body.utm?.medium),
      utm_campaign: short(body.utm?.campaign),
      country: ctx.country(),
    }).catch((e) => console.error("analytics insert failed", e)),
  );
  return json({ ok: true }, 202);
}
