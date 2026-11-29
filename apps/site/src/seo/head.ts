/**
 * The route's tags in <head>, written two ways from one list: as HTML for the
 * prerendered pages (headHtml) and onto the live document when the app
 * navigates (applyMeta). index.html keeps its own charset, viewport, icons,
 * gtag and theme tags; only the tags below change from page to page.
 */
import { SITE_NAME, type PageMeta } from "./meta";

type Tag =
  | { kind: "meta"; attr: "name" | "property"; key: string; content: string }
  | { kind: "link"; rel: string; href: string };

function tags(meta: PageMeta): Tag[] {
  const m = (attr: "name" | "property", key: string, content: string): Tag => ({ kind: "meta", attr, key, content });
  return [
    m("name", "description", meta.description),
    // A page kept out of the index names no canonical (it isn't a copy of another).
    ...(meta.noindex ? [m("name", "robots", "noindex, follow")] : [{ kind: "link" as const, rel: "canonical", href: meta.canonical }]),
    m("property", "og:type", meta.type),
    m("property", "og:site_name", SITE_NAME),
    m("property", "og:title", meta.title),
    m("property", "og:description", meta.description),
    m("property", "og:url", meta.canonical),
    m("property", "og:image", meta.image.url),
    m("property", "og:image:width", String(meta.image.width)),
    m("property", "og:image:height", String(meta.image.height)),
    m("property", "og:image:alt", meta.image.alt),
    m("name", "twitter:card", "summary_large_image"),
    m("name", "twitter:title", meta.title),
    m("name", "twitter:description", meta.description),
    m("name", "twitter:image", meta.image.url),
    m("name", "twitter:image:alt", meta.image.alt),
  ];
}

/** Every tag this module manages, so a page without one (robots) clears it. */
const MANAGED_META: ReadonlyArray<readonly ["name" | "property", string]> = [
  ["name", "description"],
  ["name", "robots"],
  ["property", "og:type"],
  ["property", "og:site_name"],
  ["property", "og:title"],
  ["property", "og:description"],
  ["property", "og:url"],
  ["property", "og:image"],
  ["property", "og:image:width"],
  ["property", "og:image:height"],
  ["property", "og:image:alt"],
  ["name", "twitter:card"],
  ["name", "twitter:title"],
  ["name", "twitter:description"],
  ["name", "twitter:image"],
  ["name", "twitter:image:alt"],
];

const JSONLD_ID = "route-jsonld";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** JSON inside <script>: "</" and the line separators can't close or break it. */
const LINE_SEPARATOR = new RegExp(String.fromCharCode(0x2028), "g");
const PARAGRAPH_SEPARATOR = new RegExp(String.fromCharCode(0x2029), "g");

export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(LINE_SEPARATOR, "\\u2028")
    .replace(PARAGRAPH_SEPARATOR, "\\u2029");
}

/** The route's <head> tags as HTML, for the prerendered pages. */
export function headHtml(meta: PageMeta): string {
  const lines = [`<title>${escapeHtml(meta.title)}</title>`];
  for (const t of tags(meta)) {
    lines.push(
      t.kind === "meta"
        ? `<meta ${t.attr}="${t.key}" content="${escapeHtml(t.content)}" />`
        : `<link rel="${t.rel}" href="${escapeHtml(t.href)}" />`,
    );
  }
  if (meta.jsonLd.length > 0) {
    const data = meta.jsonLd.length === 1 ? meta.jsonLd[0] : meta.jsonLd;
    lines.push(`<script type="application/ld+json" id="${JSONLD_ID}">${jsonForScript(data)}</script>`);
  }
  return lines.join("\n    ");
}

/** Put the route's tags on the live document (client-side navigation). */
export function applyMeta(doc: Document, meta: PageMeta): void {
  doc.title = meta.title;
  const wanted = tags(meta);
  for (const [attr, key] of MANAGED_META) {
    const tag = wanted.find((t) => t.kind === "meta" && t.attr === attr && t.key === key);
    let el = doc.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
    if (tag === undefined || tag.kind !== "meta") {
      el?.remove();
      continue;
    }
    if (el === null) {
      el = doc.createElement("meta");
      el.setAttribute(attr, key);
      doc.head.appendChild(el);
    }
    el.setAttribute("content", tag.content);
  }
  let canonical = doc.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (meta.noindex) {
    canonical?.remove();
  } else {
    if (canonical === null) {
      canonical = doc.createElement("link");
      canonical.rel = "canonical";
      doc.head.appendChild(canonical);
    }
    canonical.href = meta.canonical;
  }

  let ld = doc.getElementById(JSONLD_ID);
  if (meta.jsonLd.length === 0) {
    ld?.remove();
    return;
  }
  if (ld === null) {
    ld = doc.createElement("script");
    ld.id = JSONLD_ID;
    ld.setAttribute("type", "application/ld+json");
    doc.head.appendChild(ld);
  }
  ld.textContent = JSON.stringify(meta.jsonLd.length === 1 ? meta.jsonLd[0] : meta.jsonLd);
}
