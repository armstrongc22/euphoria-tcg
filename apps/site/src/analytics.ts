/**
 * Product analytics: named GA4 events through the gtag that index.html loads on
 * every page. Events carry only what the site itself knows (which orb, which
 * input, how many seconds in), never an email, a name or an account id. With no
 * gtag (blocked, tests, prerendering) every call is a no-op.
 *
 * The fountain events answer one question: does the cinematic homepage draw
 * people in, or get in their way? fountain_open records how each visit opened
 * (and why); the awakening events record whether it was watched, skipped (and
 * when) or failed; the orb events record the first steps into the universe.
 */
export type AnalyticsEvent =
  | "fountain_open"
  | "awakening_start"
  | "awakening_complete"
  | "awakening_skip"
  | "awakening_fallback"
  | "awakening_replay"
  | "awakening_request"
  | "orb_highlight"
  | "orb_select"
  | "dispatch_signup";

export type AnalyticsParams = Readonly<Record<string, string | number | boolean>>;

export function track(name: AnalyticsEvent, params: AnalyticsParams = {}): void {
  if (typeof window === "undefined") return;
  try {
    window.gtag?.("event", name, params);
  } catch {
    // Analytics must never break the page.
  }
}
