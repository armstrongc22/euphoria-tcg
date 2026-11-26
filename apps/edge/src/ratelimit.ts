/**
 * Best-effort, per-isolate fixed-window rate limiter.
 *
 * It blunts bursts from a single client (signup emails, analytics spam,
 * checkout hammering) at zero cost. It is NOT a global limit — production adds
 * Cloudflare rate-limiting rules in front (see JANUARY_LAUNCH_CHECKLIST.md).
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly maxEntries = 10_000) {}

  /** Returns true when the call is allowed. */
  allow(key: string, max: number, windowMs: number, nowMs: number): boolean {
    const w = this.windows.get(key);
    if (!w || nowMs - w.start >= windowMs) {
      if (this.windows.size >= this.maxEntries) this.windows.clear();
      this.windows.set(key, { start: nowMs, count: 1 });
      return true;
    }
    if (w.count >= max) return false;
    w.count++;
    return true;
  }
}
