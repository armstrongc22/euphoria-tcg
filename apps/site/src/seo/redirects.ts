/**
 * Addresses the site has moved. The same table makes the browser router's redirects (routes.tsx) and the static
 * host's _redirects file (scripts/prerender.ts writes it into dist), so an old link and a typed address both arrive.
 */
export const REDIRECTS: ReadonlyArray<readonly [from: string, to: string]> = [
  // The owner, 2026-12-04: "replace /map with /atlas".
  ["/map", "/atlas"],
];

/** Cloudflare's _redirects format: one permanent (301) redirect a line. */
export function redirectsFile(redirects: ReadonlyArray<readonly [string, string]> = REDIRECTS): string {
  return redirects.map(([from, to]) => `${from} ${to} 301\n`).join("");
}
