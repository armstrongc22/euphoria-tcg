import { SITE_URL } from "./meta";

/**
 * The XML sitemap for a list of public paths. No <lastmod>: the site has no
 * reliable modification dates yet, and a wrong one is worse than none.
 */
export function sitemapXml(paths: readonly string[]): string {
  const urls = paths.map((p) => `  <url><loc>${SITE_URL}${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
