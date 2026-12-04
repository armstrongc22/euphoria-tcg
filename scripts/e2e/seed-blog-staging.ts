/**
 * Staging only: inserts the seven launch posts exactly as the seed migration
 * does (same rows, from scripts/blog/seed-sql.ts's seedRow), through PostgREST
 * with the service key, skipping slugs that already exist. lib/env.mjs refuses
 * anything that isn't the declared synthetic staging project. Prints no keys.
 *
 *   npx tsx scripts/e2e/seed-blog-staging.ts
 */
import { BLOG_POSTS } from "../../apps/site/src/blog/posts";
import { seedRow } from "../blog/seed-sql";
// @ts-expect-error -- plain .mjs helper without type declarations
import { SB, SERVICE, assertSyntheticProject } from "./lib/env.mjs";

await assertSyntheticProject();
const rows = BLOG_POSTS.map(seedRow);
const res = await fetch(`${SB}/rest/v1/blog_posts?on_conflict=slug`, {
  method: "POST",
  headers: { ...SERVICE, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
  body: JSON.stringify(rows),
});
console.log("insert", res.status, res.ok ? "" : await res.text());
const back = await fetch(`${SB}/rest/v1/blog_posts?select=slug,number,title,eyebrow,tone,summary,kind,blocks,cta,featured_cards,source_doc,status,published_at&order=number`, { headers: SERVICE });
const got = (await back.json()) as Record<string, unknown>[];
/** JSON with object keys sorted at every level (jsonb stores keys in its own order). */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
let same = 0;
for (const want of rows) {
  const row = got.find((r) => r.slug === want.slug);
  const ok = row !== undefined && canon({ ...row, published_at: Date.parse(String(row.published_at)) }) === canon({ ...want, published_at: Date.parse(want.published_at) });
  console.log(ok ? "same" : "DIFFERS", want.slug);
  if (ok) same++;
}
console.log(`${same}/${rows.length} rows match posts.ts; ${got.length} posts on staging`);
