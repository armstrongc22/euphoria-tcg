/**
 * Links that are configured per deployment rather than written into the code:
 * the official Substack and WEBTOON pages, once they exist. Set
 * VITE_SUBSTACK_URL / VITE_WEBTOON_URL at build time (GitHub repository
 * variables in production); unset or invalid values hide the link everywhere.
 * Only https URLs are accepted.
 */
export interface ExternalLink {
  readonly key: "substack" | "webtoon";
  readonly label: string;
  readonly blurb: string;
  readonly href: string;
}

export function httpsUrl(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function externalLinks(env: { VITE_SUBSTACK_URL?: string; VITE_WEBTOON_URL?: string }): readonly ExternalLink[] {
  const links: ExternalLink[] = [];
  const substack = httpsUrl(env.VITE_SUBSTACK_URL);
  if (substack !== null) links.push({ key: "substack", label: "Substack", blurb: "The Dispatch, in full", href: substack });
  const webtoon = httpsUrl(env.VITE_WEBTOON_URL);
  if (webtoon !== null) links.push({ key: "webtoon", label: "WEBTOON", blurb: "Read the manga on WEBTOON", href: webtoon });
  return links;
}

export const EXTERNAL_LINKS: readonly ExternalLink[] = externalLinks({
  VITE_SUBSTACK_URL: import.meta.env["VITE_SUBSTACK_URL"] as string | undefined,
  VITE_WEBTOON_URL: import.meta.env["VITE_WEBTOON_URL"] as string | undefined,
});
