/**
 * URLs as Google Analytics may see them: one-time secrets in the query
 * (verification tokens, auth codes, a `next` that carries either) are replaced
 * and the fragment (Supabase puts session tokens there) is dropped. index.html
 * applies the same rule inline to the first page_view; keep the two in step.
 */
export const ANALYTICS_REDACTED_PARAMS = ["token", "code", "next", "access_token", "refresh_token", "token_hash", "email"];

export function redactForAnalytics(href: string): string {
  try {
    const url = new URL(href);
    for (const key of ANALYTICS_REDACTED_PARAMS) {
      if (url.searchParams.has(key)) url.searchParams.set(key, "redacted");
    }
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

/** pathname + redacted query, for GA's page_path. */
export function redactedPath(href: string): string {
  const safe = redactForAnalytics(href);
  if (!safe) return "/";
  const url = new URL(safe);
  return url.pathname + url.search;
}
