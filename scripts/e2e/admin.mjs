// The owner's one-time admin step, automated with the synthetic staging admin (admin.candidate@example.com, made
// admin by hand: docs/staging.md): MFA at /admin (aal1 refused, aal2 allowed), then two test chapters through the
// real admin UI: chapter 1 free (4 pages), chapter 2 premium with 2 preview pages (5 pages). Idempotent: skips
// finished chapters. The TOTP secret it enrols stays in E2E_OUT, outside the repo; reset-credentials.mjs removes it.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { launch } from "./lib/cdp.mjs";
import { writeTestPages } from "./lib/pages.mjs";
import { ADMIN_EMAIL, OUT, PAGES, READERS, SEED_PW, SITE, adminSession, assertSyntheticProject, check, edge, passwordToken, rest, shot, summary, vars } from "./lib/env.mjs";

const CHAPTERS = [
  { number: 1, title: "Staging test: free chapter", free: true, preview: 0, dir: "ch1" },
  { number: 2, title: "Staging test: premium chapter", free: false, preview: 2, dir: "ch2" },
];

await assertSyntheticProject();
writeTestPages(PAGES);
const browser = await launch({ profileRoot: OUT });
try {
  // Not an admin: refused everywhere.
  const readerTok = await passwordToken(READERS.free, SEED_PW);
  const rs = await edge("/api/admin/status", readerTok);
  check("reader.free: /api/admin/status says not an admin", rs.status === 200 && rs.json?.isAdmin === false, `HTTP ${rs.status}`);
  const png = readFileSync(path.join(PAGES, "ch1", "001.png"));
  const ru = await edge("/api/admin/assets?kind=page&filename=x.png&width=800&height=1200", readerTok, { method: "PUT", raw: png, headers: { "content-type": "image/png" } });
  check("reader.free: page upload refused", ru.status === 403 || ru.status === 401, `HTTP ${ru.status} ${ru.json?.error ?? ""}`);

  // Admin with only a password (aal1): an admin, but refused until two-factor.
  const aal1 = await passwordToken(ADMIN_EMAIL, SEED_PW);
  const as1 = await edge("/api/admin/status", aal1);
  check("admin at aal1: not treated as an admin until two-factor (is_admin() needs aal2 when mfa_required)", as1.json?.isAdmin === false && as1.json?.aal === "aal1", JSON.stringify(as1.json));
  const au1 = await edge("/api/admin/assets?kind=page&filename=x.png&width=800&height=1200", aal1, { method: "PUT", raw: png, headers: { "content-type": "image/png" } });
  check("admin at aal1: page upload refused until two-factor", au1.status === 403 || au1.status === 401, `HTTP ${au1.status} ${au1.json?.error ?? ""}`);
  const ad1 = await rest("manga_chapters?select=id&limit=1", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${aal1}` } });
  const drafts1 = await rest("manga_chapters?status=eq.draft&select=id", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${aal1}` } });
  check("admin at aal1: no admin reads through the Data API (drafts hidden)", drafts1.status === 200 && Array.isArray(drafts1.json) && drafts1.json.length === 0 && ad1.status === 200);

  // Two-factor through /admin.
  const pa = await adminSession(browser);
  check(`admin: two-factor ${pa.enrolled ? "enrolled (TOTP) and verified" : "verified with the enrolled TOTP factor"} at /admin`, true);
  const aal2 = await pa.token();
  const as2 = await edge("/api/admin/status", aal2);
  check("admin after two-factor: session is aal2", as2.json?.isAdmin === true && as2.json?.aal === "aal2", JSON.stringify(as2.json));
  await pa.shot(shot("admin-dashboard"));

  for (const ch of CHAPTERS) {
    const files = readdirSync(path.join(PAGES, ch.dir)).filter((f) => f.endsWith(".png")).sort().map((f) => path.join(PAGES, ch.dir, f));
    const existing = (await rest(`manga_chapters?number=eq.${ch.number}&select=id,slug,status,access_level,preview_pages,manga_chapter_pages(count)`)).json?.[0];
    if (existing && existing.status === "published" && existing.manga_chapter_pages?.[0]?.count === files.length) {
      check(`chapter ${ch.number}: already published with ${files.length} pages (skipped)`, true, existing.slug);
      continue;
    }
    if (existing) throw new Error(`chapter ${ch.number} exists half-made (${existing.status}); finish or delete it by hand`);

    await pa.goto(`${SITE}/admin/chapters/new`);
    await pa.fillLabel("Number", String(ch.number));
    await pa.fillLabel("Title", ch.title);
    await pa.clickText("button", "Suggest");
    await pa.eval(`[...document.querySelectorAll('label.pf-check')].find((l) => l.innerText.includes(${JSON.stringify(ch.free ? "Free for everyone" : "Premium (subscribers")})).querySelector('input').click()`);
    if (!ch.free) await pa.fillLabel("Preview pages", String(ch.preview));
    await pa.clickText("button", "Save draft");
    await pa.waitFor(`/^\\/admin\\/chapters\\/[0-9a-f-]{36}$/.test(location.pathname)`);
    const id = (await pa.url()).split("/").pop();
    check(`chapter ${ch.number}: draft saved through the editor`, true, id);

    await pa.setFiles('input[aria-label="Choose page images to upload"]', files);
    await pa.waitFor(`[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === ${JSON.stringify(`Upload ${files.length} pages`)} && !b.disabled)`);
    await pa.clickText("button", `Upload ${files.length} pages`);
    await pa.waitText(`Added ${files.length} pages.`, 60000);
    const pages = (await rest(`manga_chapter_pages?chapter_id=eq.${id}&select=position,media_assets(r2_key,content_type,kind,width,height)&order=position`)).json ?? [];
    check(`chapter ${ch.number}: ${files.length} pages uploaded in order, measured 800×1200, stored under page/`,
      pages.length === files.length && pages.every((p, i) => p.position === i + 1 && p.media_assets?.width === 800 && p.media_assets?.height === 1200 && p.media_assets?.r2_key?.startsWith("page/") && p.media_assets?.content_type === "image/png"));

    const nDialogs = pa.dialogs.length;
    await pa.clickText("button", "Publish now");
    await pa.waitText("Published. Readers can see it now.");
    check(`chapter ${ch.number}: published (the confirm dialog asked first)`, pa.dialogs.length === nDialogs + 1 && /Publish .* now\?/.test(pa.dialogs.at(-1)));
    const row = (await rest(`manga_chapters?id=eq.${id}&select=slug,status,access_level,preview_pages,publish_at`)).json?.[0];
    check(`chapter ${ch.number}: stored as ${ch.free ? "free" : `premium with ${ch.preview} preview pages`}, released`,
      row?.status === "published" && row.access_level === (ch.free ? "free" : "premium") && (ch.free || row.preview_pages === ch.preview) && Date.parse(row.publish_at) <= Date.now(), row?.slug);
    await pa.shot(shot(`admin-chapter-${ch.number}`));
  }
  const errs = pa.consoleErrors.filter((e) => e && !/Failed to load resource/.test(e));
  if (errs.length) console.log(`note  console errors: ${errs.slice(0, 3).join(" | ").slice(0, 300)}`);
} catch (e) {
  check("script completed", false, e.message.slice(0, 600));
} finally {
  await browser.close();
  summary();
}
