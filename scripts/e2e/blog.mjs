// The blog from the database and its editor, on staging, in a real browser:
// - signed out, /blog lists the seven seeded posts and a post renders from its row;
// - the admin (PIN and emailed code, as in admin.mjs) sees the Editor link and the Blog list;
// - a new post with a paragraph and an uploaded image is saved as a draft: hidden from the public (Data API, page,
//   image); published: on the blog with its image served publicly; unpublished: gone again; then deleted.
// Leaves staging as it found it (the test post and its image are removed). Needs the seven posts seeded
// (seed-blog-staging.ts) and the staging admin (admin.mjs).
import path from "node:path";
import { launch } from "./lib/cdp.mjs";
import { writeTestPages } from "./lib/pages.mjs";
import { ANON, EDGE, OUT, PAGES, SITE, adminSession, assertSyntheticProject, check, rest, runId, shot, sleep, summary } from "./lib/env.mjs";

const SEEDED = ["what-is-euphoria", "the-world-of-euphoria", "dwarves", "monks", "surfers", "shamans", "port-troy"];

/** Fills the input whose label starts with `label` (labels can carry a character counter). */
async function fill(page, label, value) {
  const find = `[...document.querySelectorAll('label')].find((l) => l.textContent.trim().startsWith(${JSON.stringify(label)}) && l.htmlFor && document.getElementById(l.htmlFor))`;
  await page.waitFor(find);
  await page.eval(`(() => { const el = document.getElementById((${find}).htmlFor);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}

const mediaStatus = async (asset) => (await fetch(`${EDGE}/media/p/${asset}`)).status;

await assertSyntheticProject();
writeTestPages(PAGES);
const png = path.join(PAGES, "ch1", "001.png");
const browser = await launch({ profileRoot: OUT });
const title = `Staging test dispatch ${runId()}`;
const started = new Date(Date.now() - 5000).toISOString();
let postId = null;
try {
  // ── Signed out: the blog comes from the database ─────────────────────────────
  const pub = await browser.context("blog reader");
  await pub.goto(`${SITE}/blog`);
  await pub.waitText("Port Troy", 30000);
  const listed = await pub.eval(`[...document.querySelectorAll('a[href^="/blog/"]')].map((a) => a.getAttribute('href'))`);
  check("signed out: /blog lists the seven seeded posts", SEEDED.every((s) => listed.includes(`/blog/${s}`)), `${new Set(listed).size} post links`);
  await pub.goto(`${SITE}/blog/dwarves`);
  await pub.waitText("The Alacapati Rajahs", 30000);
  check("signed out: a seeded post renders from its row (Dwarves, with its headings)", (await pub.eval("document.title")).startsWith("The Dwarves"));
  await pub.shot(shot("blog-dwarves"));
  await pub.goto(`${SITE}/blog/shamans`);
  await pub.waitText("PUBLIC ARCHIVES AVAILABLE", 30000);
  check("signed out: the Shamans entry keeps its restricted archive page", true);

  // ── The admin ────────────────────────────────────────────────────────────────
  const pa = await adminSession(browser, "blog admin");
  await pa.goto(`${SITE}/blog`);
  await pa.waitFor(`[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Editor' && a.getAttribute('href') === '/admin')`, 30000);
  check("admin: the site nav shows the Editor link to /admin", true);
  await pa.goto(`${SITE}/admin/blog`);
  await pa.waitText("Port Troy", 30000);
  const adminRows = await pa.eval(`document.querySelectorAll('table tbody tr, [data-blog-row]').length`);
  check("admin: /admin/blog lists the seven posts", adminRows >= 7, `${adminRows} rows`);
  await pa.shot(shot("blog-admin-list"));

  // New post: a paragraph and an uploaded image.
  await pa.goto(`${SITE}/admin/blog/new`);
  await fill(pa, "Title", title);
  await fill(pa, "Summary", "A test post written by the staging browser suite.");
  await pa.clickText("button", "+ Paragraph");
  await fill(pa, "Paragraph text", "First paragraph, written by the browser suite.");
  await pa.clickText("button", "+ Image");
  await pa.setFiles('li[data-kind="img"] input[type="file"]', [png]);
  await pa.waitFor(`!!document.querySelector('li[data-kind="img"] input[type="file"][aria-label^="Replace"]') || /Upload failed/.test(document.querySelector('li[data-kind="img"]').innerText)`, 60000);
  const pickerText = await pa.eval(`document.querySelector('li[data-kind="img"]').innerText`);
  if (/Upload failed/.test(pickerText)) throw new Error(`image upload: ${pickerText.replace(/\s+/g, " ").slice(0, 300)}`);
  await fill(pa, "Alt text", "A grey test page");
  await pa.shot(shot("blog-editor-new"));
  await pa.clickText("button", "Save draft");
  await pa.waitFor(`/^\\/admin\\/blog\\/[0-9a-f-]{36}$/.test(location.pathname)`, 30000);
  postId = (await pa.url()).split("/").pop();
  const row = (await rest(`blog_posts?id=eq.${postId}&select=slug,status,blocks,published_at`)).json?.[0];
  const img = row?.blocks?.find((b) => b.kind === "img");
  check("draft saved through the editor: the paragraph and the image block, unpublished",
    row?.status === "draft" && row.blocks.some((b) => b.kind === "p" && b.text === "First paragraph, written by the browser suite.") && /^[0-9a-f-]{36}$/.test(img?.asset ?? "") && img.alt === "A grey test page" && row.published_at === null,
    row?.slug);
  const asset = (await rest(`media_assets?id=eq.${img?.asset}&select=kind,r2_key,width,height`)).json?.[0];
  check("the image is a blog asset stored under blog/, measured 800×1200", asset?.kind === "blog" && asset.r2_key.startsWith("blog/") && asset.width === 800 && asset.height === 1200);

  // Hidden while a draft.
  const anonDraft = await rest(`blog_posts?slug=eq.${row.slug}&select=slug`, { headers: ANON });
  check("draft: the Data API hides it from the public", anonDraft.status === 200 && anonDraft.json.length === 0);
  check("draft: its image is not public", (await mediaStatus(img.asset)) === 404);

  // Publish.
  await pa.clickText("button", "Publish");
  await pa.waitText("Published. It's on the blog now.", 30000);
  const anonLive = await rest(`blog_posts?slug=eq.${row.slug}&select=slug,published_at`, { headers: ANON });
  check("published: the public can read it, with its date stamped", anonLive.json?.length === 1 && anonLive.json[0].published_at !== null);
  // The Worker remembers a public/not-public verdict for 60 s, so the image appears within about a minute.
  let st = 0;
  for (let i = 0; i < 16 && st !== 200; i++) { st = await mediaStatus(img.asset); if (st !== 200) await sleep(5000); }
  check("published: its image is served publicly", st === 200, `HTTP ${st}`);
  await pub.goto(`${SITE}/blog/${row.slug}`);
  await pub.waitText("First paragraph, written by the browser suite.", 30000);
  await pub.waitFor(`[...document.querySelectorAll('img')].some((i) => i.alt === 'A grey test page' && i.complete && i.naturalWidth === 800)`, 30000);
  check("published: signed out, the post shows with its title, paragraph and image", (await pub.eval("document.title")).startsWith(title));
  await pub.shot(shot("blog-new-post-public"));
  await pub.goto(`${SITE}/blog`);
  await pub.waitText(title, 90000);
  check("published: it is on the /blog list", true);

  // Unpublish, then delete.
  await pa.clickText("button", "Unpublish");
  await pa.waitText("Unpublished.", 30000);
  const anonGone = await rest(`blog_posts?slug=eq.${row.slug}&select=slug`, { headers: ANON });
  check("unpublished: hidden from the public again", anonGone.json?.length === 0);
  await pa.clickText("button", "Delete draft…");
  await pa.clickText("button", "Delete draft");
  await pa.waitFor(`location.pathname === '/admin/blog'`, 30000);
  const after = await rest(`blog_posts?id=eq.${postId}&select=id`);
  check("deleted: the draft is gone", after.json?.length === 0);
  if (after.json?.length === 0) postId = null;
  // The editor removes the post's images once nothing else uses them (in the background, after the delete).
  let imageRows = null;
  for (let i = 0; i < 20 && imageRows !== 0; i++) {
    imageRows = (await rest(`media_assets?id=eq.${img.asset}&select=id`)).json?.length ?? null;
    if (imageRows !== 0) await sleep(1000);
  }
  check("deleted: its image is removed too", imageRows === 0, imageRows === 0 ? "" : `${imageRows} row(s) left after 20 s`);

  const seeded = await rest(`blog_posts?status=eq.published&select=slug`, { headers: ANON });
  check("the seven seeded posts are untouched", seeded.json?.length === 7 && SEEDED.every((s) => seeded.json.some((r) => r.slug === s)));
  const errs = [...pa.consoleErrors, ...pub.consoleErrors].filter((e) => e && !/Failed to load resource/.test(e));
  if (errs.length) console.log(`note  console errors: ${errs.slice(0, 3).join(" | ").slice(0, 300)}`);
} catch (e) {
  check("script completed", false, e.message.slice(0, 600));
} finally {
  if (postId) {
    // Leave staging as it was, even after a failure.
    await rest(`blog_posts?id=eq.${postId}`, { method: "PATCH", body: { status: "draft" } });
    await rest(`blog_posts?id=eq.${postId}`, { method: "DELETE" });
  }
  // An image uploaded by a run that failed before saving is never referenced: remove its row.
  const stray = await rest(`media_assets?kind=eq.blog&original_filename=eq.001.png&created_at=gte.${encodeURIComponent(started)}&select=id`);
  for (const { id } of stray.json ?? []) await rest(`media_assets?id=eq.${id}`, { method: "DELETE" });
  if (stray.json?.length) console.log(`note  removed ${stray.json.length} unsaved test image(s)`);
  await browser.close();
  summary();
}
