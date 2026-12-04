// The owner's one-time admin step, automated with the synthetic staging admin (admin.candidate@example.com, made
// admin by hand: docs/staging.md): the admin unlock at /admin (password alone refused; the PIN, then a code emailed
// to the admin mailbox, unlock that sign-in session only), then two test chapters through the real admin UI:
// chapter 1 free (4 pages), chapter 2 premium with 2 preview pages (5 pages). Idempotent: skips finished chapters.
// The PIN it sets stays in E2E_OUT, outside the repo; reset-credentials.mjs deletes it and the PIN on staging.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { launch } from "./lib/cdp.mjs";
import { writeTestPages } from "./lib/pages.mjs";
import { ADMIN_EMAIL, OUT, PAGES, READERS, SEED_PW, SITE, adminPin, adminSession, assertSyntheticProject, check, edge, passwordToken, rest, shot, summary, vars } from "./lib/env.mjs";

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

  // Admin with only a password: an admin account, but refused until this session is unlocked.
  const pw = await passwordToken(ADMIN_EMAIL, SEED_PW);
  const as1 = await edge("/api/admin/status", pw);
  check("admin with only a password: not treated as an admin (is_admin() needs an unlocked session); the Worker can email codes",
    as1.json?.isAdmin === false && as1.json?.adminCodes === true, JSON.stringify(as1.json));
  const au1 = await edge("/api/admin/assets?kind=page&filename=x.png&width=800&height=1200", pw, { method: "PUT", raw: png, headers: { "content-type": "image/png" } });
  check("admin with only a password: page upload refused", au1.status === 403 || au1.status === 401, `HTTP ${au1.status} ${au1.json?.error ?? ""}`);
  const ad1 = await rest("manga_chapters?select=id&limit=1", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${pw}` } });
  const drafts1 = await rest("manga_chapters?status=eq.draft&select=id", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${pw}` } });
  check("admin with only a password: no admin reads through the Data API (drafts hidden)", drafts1.status === 200 && Array.isArray(drafts1.json) && drafts1.json.length === 0 && ad1.status === 200);
  let wrong = await edge("/api/admin/unlock/pin", pw, { method: "POST", body: { pin: "0000000" } });
  if (wrong.status === 429 && wrong.json?.error === "code_too_soon") {
    // A code went out under a minute ago (an earlier run): the Worker refuses before checking the PIN, so no attempt
    // was spent. Wait it out and try again.
    check("a PIN within a minute of the last code is refused before the PIN is checked", Number(wrong.json?.retryAfter) > 0);
    await new Promise((r) => setTimeout(r, (Number(wrong.json.retryAfter) + 2) * 1000));
    wrong = await edge("/api/admin/unlock/pin", pw, { method: "POST", body: { pin: "0000000" } });
  }
  check("a wrong PIN is refused and counted (or, before the first PIN, setup is asked for)",
    (wrong.status === 403 && wrong.json?.error === "wrong_pin" && wrong.json?.attemptsLeft <= 4) || (wrong.status === 409 && wrong.json?.error === "pin_not_set" && adminPin.load() === null),
    `HTTP ${wrong.status} ${wrong.json?.error ?? ""}`);

  // The PIN and the emailed code through /admin.
  const pa = await adminSession(browser);
  check(`admin: ${pa.enrolled ? "PIN set with the emailed setup code" : "unlocked with the PIN and the emailed code"} at /admin`, true);
  const unlocked = await pa.token();
  const as2 = await edge("/api/admin/status", unlocked);
  check("admin after the PIN and the code: this session is admin", as2.json?.isAdmin === true, JSON.stringify(as2.json));
  const as3 = await edge("/api/admin/status", pw);
  const drafts3 = await rest("manga_chapters?status=eq.draft&select=id", { headers: { apikey: vars.SUPABASE_ANON_KEY, Authorization: `Bearer ${pw}` } });
  check("the admin's other sign-in session stays locked (the unlock is bound to its own session)",
    as3.json?.isAdmin === false && Array.isArray(drafts3.json) && drafts3.json.length === 0, JSON.stringify(as3.json));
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
