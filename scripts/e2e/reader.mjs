// Reader access on staging: free chapter, premium preview and lock, direct and tampered page-image URLs.
// Personas: signed out, reader.free (no Premium), reader.granted (complimentary grant). Desktop and phone viewports.
import { launch } from "./lib/cdp.mjs";
import { CHAPTERS, EDGE, OUT, READERS, SEED_PW, SITE, assertSyntheticProject, check, edge, login, passwordToken, rest, shot, sleep, summary, vars } from "./lib/env.mjs";

await assertSyntheticProject();
const CH1 = CHAPTERS.free;
const CH2 = CHAPTERS.premium;
const tok = { free: await passwordToken(READERS.free, SEED_PW), granted: await passwordToken(READERS.granted, SEED_PW) };

// ── Manifests, straight from the Worker ─────────────────────────────────────
const m = {
  ch1Out: await edge(`/api/chapters/${CH1}/manifest`),
  ch2Out: await edge(`/api/chapters/${CH2}/manifest`),
  ch2Free: await edge(`/api/chapters/${CH2}/manifest`, tok.free),
  ch2Granted: await edge(`/api/chapters/${CH2}/manifest`, tok.granted),
};
const urls = (r) => r.json?.pages?.map((p) => p.url) ?? [];
check("free chapter, signed out: all 4 pages have signed URLs (reason free)", m.ch1Out.status === 200 && m.ch1Out.json.access.reason === "free" && urls(m.ch1Out).length === 4 && urls(m.ch1Out).every(Boolean));
for (const [label, r, reason] of [["signed out", m.ch2Out, "signed_out"], ["reader.free", m.ch2Free, "not_subscribed"]]) {
  const p = r.json?.pages ?? [];
  check(`premium chapter, ${label}: pages 1–2 signed, pages 3–5 locked with no URL and no alt text (reason ${reason})`,
    r.status === 200 && r.json.access.reason === reason && r.json.access.entitled === false && r.json.access.lockedPages === 3 &&
    p.length === 5 && p.slice(0, 2).every((x) => x.url && !x.locked) && p.slice(2).every((x) => x.url === null && x.locked && x.alt === null));
}
check("premium chapter, reader.granted: entitled through the grant, all 5 pages signed",
  m.ch2Granted.json?.access?.entitled === true && m.ch2Granted.json.access.reason === "subscriber" && urls(m.ch2Granted).every(Boolean) && urls(m.ch2Granted).length === 5);
const exp = Date.parse(m.ch2Free.json?.expiresAt ?? 0);
check("signed URLs are short-lived", exp > Date.now() && exp - Date.now() <= 3600_000 + 5000, `${Math.round((exp - Date.now()) / 60000)} min`);

// ── Direct and tampered page-image URLs ─────────────────────────────────────
const ch2Pages = (await rest(`manga_chapters?slug=eq.${CH2}&select=manga_chapter_pages(position,asset_id,media_assets(r2_key))`)).json?.[0]?.manga_chapter_pages?.sort((a, b) => a.position - b.position) ?? [];
const key3 = ch2Pages[2]?.media_assets?.r2_key;
const asset3 = ch2Pages[2]?.asset_id;
const good = new URL(m.ch2Free.json.pages[0].url, EDGE);
const get = async (u) => { const r = await fetch(new URL(u, EDGE), { redirect: "manual" }); const b = Buffer.from(await r.arrayBuffer()); return { status: r.status, type: r.headers.get("content-type"), cc: r.headers.get("cache-control"), png: b.subarray(1, 4).toString() === "PNG" }; };
const ok1 = await get(good.pathname + good.search);
check("a preview page's signed URL serves the image", ok1.status === 200 && ok1.png && /image\/png/.test(ok1.type ?? ""), `${ok1.status} ${ok1.type} ${ok1.cc}`);
check("…marked private (no shared caching)", /private/.test(ok1.cc ?? ""), ok1.cc ?? "");
const enc = (k) => k.split("/").map(encodeURIComponent).join("/");
const attempts = [
  ["locked page 3 by its storage key, no signature", `/media/s/${enc(key3)}`],
  ["locked page 3 with page 1's signature", `/media/s/${enc(key3)}${good.search}`],
  ["page 1 with a changed signature", (() => { const u = new URL(good); const s = u.searchParams.get("s"); u.searchParams.set("s", (s[0] === "A" ? "B" : "A") + s.slice(1)); return u.pathname + u.search; })()],
  ["page 1 with a later expiry", (() => { const u = new URL(good); u.searchParams.set("e", String(Number(u.searchParams.get("e")) + 3600)); return u.pathname + u.search; })()],
  ["page 1 with an expiry in the past", (() => { const u = new URL(good); u.searchParams.set("e", "1700000000"); return u.pathname + u.search; })()],
  ["page 1 with the signature removed", (() => { const u = new URL(good); u.searchParams.delete("s"); return u.pathname + u.search; })()],
  ["a path-traversal key", `/media/s/page/..%2F..%2Fcover%2Fx.png${good.search}`],
];
for (const [label, u] of attempts) {
  const r = await get(u);
  check(`tampered: ${label} → refused`, (r.status === 403 || r.status === 404) && !r.png, `HTTP ${r.status}`);
}
const pub = await get(`/media/p/${asset3}`);
check("tampered: locked page 3 through the public media route → 404 (pages are never public)", pub.status === 404 && !pub.png, `HTTP ${pub.status}`);
const sameKeyThroughSite = await fetch(`${SITE}/media/s/${enc(key3)}`, { redirect: "manual" });
check("tampered: the same through the site's proxy → refused", sameKeyThroughSite.status === 403 || sameKeyThroughSite.status === 404, `HTTP ${sameKeyThroughSite.status}`);
const dataApi = await rest("media_assets?select=r2_key", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${tok.free}` } });
check("reader.free can't list storage keys through the Data API", dataApi.status === 200 && Array.isArray(dataApi.json) && dataApi.json.length === 0, `${dataApi.json?.length ?? "?"} rows`);

// ── In the browser ──────────────────────────────────────────────────────────
async function readThrough(page, slug, query = "?page=1") {
  await page.goto(`${SITE}/manga/read/${slug}${query}`);
  await page.waitFor(`document.querySelector('img.rdr-img') || /Free preview complete|Premium chapter/i.test(document.body.innerText)`);
  const seen = [];
  for (let i = 0; i < 10; i++) {
    await page.waitFor(`(() => { const im = document.querySelector('img.rdr-img'); return !im || (im.complete && im.naturalWidth > 0); })() || /didn't load/.test(document.body.innerText)`, 15000);
    const img = await page.eval(`(() => { const im = document.querySelector('img.rdr-img'); return im ? { alt: im.alt, w: im.naturalWidth, src: im.src.includes('/media/s/') } : null; })()`);
    if (!img) break;
    seen.push(img);
    const next = await page.eval(`(() => { const b = document.querySelector('button[aria-label="Next page"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
    if (!next) break;
    await sleep(400);
  }
  return { seen, text: await page.text() };
}

const PREMIUM_ON = m.ch2Free.json?.access?.premiumEnabled === true;
console.log(`info  site setting premium_enabled = ${PREMIUM_ON}`);
const browser = await launch({ profileRoot: OUT });
try {
  for (const [vp, opts] of [["desktop", {}], ["phone", { mobile: true }]]) {
    const personas = [["signed out", null], ["reader.free", READERS.free], ["reader.granted", READERS.granted]];
    for (const [who, email] of personas) {
      const p = await browser.context(`${who} (${vp})`, opts);
      if (email) {
        await p.goto(`${SITE}/account/login?next=%2Fmanga`);
        await login(p, email, SEED_PW);
        await p.waitFor(`location.pathname === '/manga'`);
      }
      if (email && vp === "phone") {
        const resume = await readThrough(p, CH1, "");
        check(`${vp}, ${who}: opening chapter 1 again resumes at the page saved on the desktop`, resume.seen[0]?.alt === "Page 4", resume.seen[0]?.alt ?? "none");
      }
      const r1 = await readThrough(p, CH1);
      check(`${vp}, ${who}: free chapter shows all 4 pages, each image loaded at 800 px`, r1.seen.length === 4 && r1.seen.every((s) => s.w === 800 && s.src), `${r1.seen.length} pages`);
      const before = p.requests.length;
      const r2 = await readThrough(p, CH2);
      const mediaReqs = p.requests.slice(before).filter((q) => q.url.includes("/media/s/"));
      if (who === "reader.granted") {
        check(`${vp}, ${who}: premium chapter shows all 5 pages`, r2.seen.length === 5 && r2.seen.every((s) => s.w === 800), `${r2.seen.length} pages`);
        check(`${vp}, ${who}: no paywall`, !/Free preview complete/i.test(r2.text));
      } else {
        check(`${vp}, ${who}: premium chapter shows the 2 preview pages, then the paywall`,
          r2.seen.length === 2 && r2.seen.every((s) => s.w === 800) && /Free preview complete/i.test(r2.text) && /Preview ended · 2 of 5 pages/i.test(r2.text), `${r2.seen.length} pages`);
        check(`${vp}, ${who}: the browser never requested a locked page image`, new Set(mediaReqs.map((q) => q.url)).size <= 2, `${new Set(mediaReqs.map((q) => q.url)).size} distinct page URLs`);
        if (PREMIUM_ON) check(`${vp}, ${who}: the paywall says 3 pages are for members and offers Subscribe`, /remaining 3 pages are for members/i.test(r2.text) && /Subscribe/.test(r2.text));
        else check(`${vp}, ${who}: Premium is switched off in site settings, so the paywall says subscriptions open soon and offers no Subscribe`, /Subscriptions open soon/i.test(r2.text) && !/Subscribe/.test(r2.text.replace(/subscriptions/gi, "")));
        await p.shot(shot(`reader-paywall-${vp}-${who.replace(/\W+/g, "_")}`));
      }
      const errs = p.consoleErrors.filter((e) => e && !/Failed to load resource/.test(e));
      if (errs.length) console.log(`note  console errors (${p.name}): ${errs.slice(0, 3).join(" | ").slice(0, 300)}`);
      await p.close();
    }
  }
} catch (e) {
  check("script completed", false, e.message.slice(0, 600));
} finally {
  await browser.close();
  summary();
}
