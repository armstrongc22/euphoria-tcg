// Shared set-up for the staging browser suites (scripts/e2e/README.md).
//
// Reads apps/edge/.dev.vars (git-ignored) and refuses to run unless every guard
// says this is the staging stack: a declared staging ref that differs from
// production's, a Supabase URL on that ref, a site and Worker on this machine,
// and only synthetic accounts in the project. Never prints a key, password,
// token or TOTP secret. Writes screenshots, run state and the admin's TOTP
// secret OUTSIDE the repo (E2E_OUT, default <os tmp>/euphoria-e2e).
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const OUT = path.resolve(process.env.E2E_OUT ?? path.join(os.tmpdir(), "euphoria-e2e"));
export const SHOTS = path.join(OUT, "shots");
export const STATE = path.join(OUT, "state");
export const PAGES = path.join(OUT, "pages");
export const STRIPE_LOG = path.resolve(process.env.E2E_STRIPE_LOG ?? path.join(OUT, "stripe.log"));
for (const d of [OUT, SHOTS, STATE]) mkdirSync(d, { recursive: true });

export const SITE = (process.env.E2E_SITE ?? "http://127.0.0.1:5173").replace(/\/+$/, "");
export const EDGE = (process.env.E2E_EDGE ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEV_VARS = path.resolve(process.env.E2E_DEV_VARS ?? path.join(REPO, "apps/edge/.dev.vars"));
if (!existsSync(DEV_VARS)) throw new Error(`Missing ${path.relative(REPO, DEV_VARS)} (docs/staging.md step 7).`);
export const vars = Object.fromEntries(readFileSync(DEV_VARS, "utf8").split(/\r?\n/)
  .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim().replace(/^"(.*)"$/, "$1")]));

// ── Guards: staging only ──────────────────────────────────────────────────────
const REF = vars.SUPABASE_PROJECT_REF ?? "";
const PROD_REF = vars.PRODUCTION_SUPABASE_PROJECT_REF ?? "";
export const SB = (vars.SUPABASE_URL ?? "").replace(/\/+$/, "");
const refuse = (why) => { throw new Error(`Refusing to run the browser suites: ${why}`); };
if (!/^[a-z0-9]{20}$/.test(REF) || !/^[a-z0-9]{20}$/.test(PROD_REF)) refuse("SUPABASE_PROJECT_REF and PRODUCTION_SUPABASE_PROJECT_REF must both be declared");
if (REF === PROD_REF) refuse("the declared project is production");
if (SB !== `https://${REF}.supabase.co`) refuse("SUPABASE_URL is not the declared staging project");
if (/production/i.test(vars.ENVIRONMENT ?? "")) refuse("ENVIRONMENT says production");
for (const [name, url] of [["E2E_SITE", SITE], ["E2E_EDGE", EDGE]]) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) refuse(`${name} must be a local dev server, not ${new URL(url).host}`);
}
for (const k of ["SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "STAGING_SEED_PASSWORD"]) if (!vars[k]) refuse(`${k} is missing from .dev.vars`);

export const SERVICE = /^sb_secret_/.test(vars.SUPABASE_SERVICE_ROLE_KEY)
  ? { apikey: vars.SUPABASE_SERVICE_ROLE_KEY }
  : { apikey: vars.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${vars.SUPABASE_SERVICE_ROLE_KEY}` };
export const ANON = { apikey: vars.SUPABASE_ANON_KEY };
export const SEED_PW = vars.STAGING_SEED_PASSWORD;

/** Every account in the project must be synthetic (reserved test domains), as in the staging-only SQL guards. */
export const TEST_EMAIL = /@((.+\.)?example\.(com|net|org)|.+\.(test|example|invalid))$/i;
export async function assertSyntheticProject() {
  for (let page = 1; page < 50; page++) {
    const { status, json } = await authAdmin(`admin/users?page=${page}&per_page=200`);
    if (status !== 200) refuse(`can't list the project's accounts (HTTP ${status})`);
    const users = json?.users ?? [];
    if (users.some((u) => !u.email || !TEST_EMAIL.test(u.email))) refuse("the project has an account outside reserved test domains, so it is not staging");
    if (users.length < 200) return;
  }
}

// ── Results ───────────────────────────────────────────────────────────────────
export const results = [];
export function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  return !!ok;
}
export function note(text) { console.log(`note  ${text}`); }
export function summary() {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
export const runId = () => Date.now().toString(36);
export const shot = (name) => path.join(SHOTS, `${name}.png`);
export const state = {
  load: (name) => { const f = path.join(STATE, `${name}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; },
  save: (name, v) => writeFileSync(path.join(STATE, `${name}.json`), JSON.stringify(v, null, 2)),
  clear: () => rmSync(STATE, { recursive: true, force: true }),
};

// ── HTTP ──────────────────────────────────────────────────────────────────────
const parse = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
export async function rest(pathq, { method = "GET", body, headers = SERVICE } = {}) {
  const r = await fetch(`${SB}/rest/v1/${pathq}`, { method, headers: { ...headers, "content-type": "application/json", Prefer: "return=representation" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: parse(await r.text()) };
}
export async function authAdmin(pathq, { method = "GET", body } = {}) {
  const r = await fetch(`${SB}/auth/v1/${pathq}`, { method, headers: { ...SERVICE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  return { status: r.status, json: parse(await r.text()) };
}
/** Calls Supabase Auth as a signed-in user (or anonymously), the way a browser client would. */
export async function authAs(pathq, token, { method = "GET", body } = {}) {
  const r = await fetch(`${SB}/auth/v1/${pathq}`, { method, headers: { ...ANON, ...(token ? { Authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: parse(await r.text()) };
}
export async function edge(pathq, token, { method = "GET", body, raw, headers = {} } = {}) {
  const h = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(`${EDGE}${pathq}`, { method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined), redirect: "manual" });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, json: parse(buf.toString("utf8")), headers: r.headers, bytes: buf.length };
}
/** Password sign-in through Supabase Auth: { status, access, refresh }. */
export async function signIn(email, password) {
  const r = await authAs("token?grant_type=password", null, { method: "POST", body: { email, password } });
  return { status: r.status, access: r.json?.access_token ?? null, refresh: r.json?.refresh_token ?? null };
}
export async function passwordToken(email, password) { return (await signIn(email, password)).access; }
export async function userIdByEmail(email) {
  for (let page = 1; page < 50; page++) {
    const { json } = await authAdmin(`admin/users?page=${page}&per_page=200`);
    const u = (json?.users ?? []).find((x) => x.email === email.toLowerCase());
    if (u) return u.id;
    if ((json?.users ?? []).length < 200) return null;
  }
  return null;
}

/** The verification email the Worker's log mailer captured for `to` (dev outbox), newest first. */
export async function outboxLink(to, { after = 0 } = {}) {
  for (let i = 0; i < 30; i++) {
    const box = (await edge("/api/dev/outbox")).json?.messages ?? [];
    const msg = [...box].reverse().find((m, idx) => String(m.to).toLowerCase() === to.toLowerCase() && box.length - 1 - idx >= after);
    const m = msg && new RegExp(`${SITE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/account/verify\\?token=([A-Za-z0-9_-]+)`).exec(msg.text ?? "");
    if (m) return { link: m[0], token: m[1], subject: msg.subject };
    await sleep(500);
  }
  return null;
}
export async function outboxSize() { return ((await edge("/api/dev/outbox")).json?.messages ?? []).length; }

// ── Browser helpers ───────────────────────────────────────────────────────────
export async function login(page, email, password) {
  await page.waitFor(`document.querySelector('input[name="password"]')`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('form button[type="submit"]');
}

/** Registers through the site's own sign-up form (/account/signup), as a reader would. */
export async function registerThroughSite(page, { email, password, nickname }, next = "/account") {
  await page.goto(`${SITE}/account/signup?next=${encodeURIComponent(next)}`);
  await page.waitFor(`document.querySelector('input[name="new-password"]')`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="new-password"]', password);
  await page.fill('input[name="confirm-password"]', password);
  if (nickname) await page.fill('input[name="nickname"]', nickname);
  await page.eval(`(() => { const l = [...document.querySelectorAll('label')].find((x) => x.innerText.includes('I agree to the')); const i = l && (l.querySelector('input[type=checkbox]') || document.getElementById(l.htmlFor)); if (i && !i.checked) i.click(); })()`);
  await page.clickText("button", "Create account");
}

/** Waits for the site to finish a sign-up: on /account signed in as email, or throws with the form's own message. */
export async function signedUpAs(page, email) {
  const done = `location.pathname === '/account' && document.body.innerText.includes(${JSON.stringify(email)})`;
  const refused = `location.pathname === '/account/signup' && /can't be used|already exists|Check your email to finish/.test(document.body.innerText)`;
  await page.waitFor(`(${done}) || (${refused})`, 30000);
  if (await page.eval(done)) return;
  const said = await page.eval(`(document.querySelector('[role="alert"]')?.innerText || document.querySelector('h1, h2')?.innerText || '').trim()`);
  throw new Error(`the site did not sign up ${email}: "${said.slice(0, 120)}". With Supabase Confirm email ON, sign-ups of reserved test addresses are refused (docs/staging.md step 4)`);
}

// ── TOTP (RFC 6238, SHA-1, 30 s, 6 digits) for the synthetic staging admin ──
function base32(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = ""; const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) { const v = A.indexOf(c); if (v >= 0) bits += v.toString(2).padStart(5, "0"); }
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret, t = Date.now()) {
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / 30)));
  const h = createHmac("sha1", base32(secret)).update(ctr).digest();
  const o = h[19] & 15;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
let lastCodeWindow = -1;
/** A fresh code, never reusing a 30 s window and never within 3 s of its end. */
export async function freshTotp(secret) {
  for (;;) {
    const now = Date.now(); const win = Math.floor(now / 30000); const left = 30000 - (now % 30000);
    if (win !== lastCodeWindow && left > 3000) { lastCodeWindow = win; return totp(secret, now); }
    await sleep(left + 200);
  }
}
export const ADMIN_EMAIL = "admin.candidate@example.com";
const SECRET_FILE = path.join(OUT, ".admin_totp");
export const adminSecret = {
  load: () => (existsSync(SECRET_FILE) ? readFileSync(SECRET_FILE, "utf8").trim() : null),
  save: (s) => writeFileSync(SECRET_FILE, s, { mode: 0o600 }),
  clear: () => rmSync(SECRET_FILE, { force: true }),
};

/** Signs the admin in through the site and passes the /admin two-factor step (enrolling once). Returns the page. */
export async function adminSession(browser, name = "admin", opts) {
  const pa = await browser.context(name, opts);
  await pa.goto(`${SITE}/account/login?next=%2Fadmin`);
  await login(pa, ADMIN_EMAIL, SEED_PW);
  await pa.waitFor(`location.pathname.startsWith('/admin') && /Two-factor verification|Set up two-factor|Chapters/.test(document.body.innerText)`);
  if (await pa.eval(`document.body.innerText.includes('Two-factor verification')`)) {
    await pa.waitFor(`document.querySelector('input.adm-code') || [...document.querySelectorAll('button')].some((b) => b.innerText.includes('Set up two-factor'))`);
    let secret = adminSecret.load();
    if (await pa.eval(`[...document.querySelectorAll('button')].some((b) => b.innerText.includes('Set up two-factor'))`)) {
      await pa.clickText("button", "Set up two-factor");
      await pa.waitFor(`document.querySelector('code.adm-secret')`);
      secret = (await pa.eval(`document.querySelector('code.adm-secret').textContent`)).replace(/\s+/g, "");
      adminSecret.save(secret);
      pa.enrolled = true;
    }
    if (!secret) throw new Error("the staging admin has a TOTP factor this machine has no secret for: run reset-credentials.mjs, then admin.mjs");
    await pa.fill("input.adm-code", await freshTotp(secret));
    await pa.click('form.pf-form button[type="submit"]');
    await pa.waitFor(`location.pathname.startsWith('/admin') && !document.body.innerText.includes('Two-factor verification')`);
  }
  return pa;
}

/**
 * A new synthetic account made the way a reader makes one: the site's sign-up form, then (unless verify is false)
 * the verification link the Worker emailed, opened and confirmed in the same browser. Returns { id, email, password }.
 */
export async function siteAccount(browser, email, password, { verify = true } = {}) {
  const page = await browser.context(`sign-up ${email}`);
  try {
    const before = await outboxSize();
    await registerThroughSite(page, { email, password });
    await signedUpAs(page, email);
    const id = await userIdByEmail(email);
    if (!id) throw new Error(`signing up ${email} through the site created no account`);
    if (verify) {
      const mail = await outboxLink(email, { after: before });
      if (!mail) throw new Error(`no verification email for ${email} in the dev outbox`);
      await page.goto(mail.link);
      await page.waitText("Confirm my email");
      await page.clickText("button", "Confirm my email");
      await page.waitText("Your email is confirmed");
    }
    return { id, email, password };
  } finally {
    await page.close();
  }
}

export const CHAPTERS = { free: "chapter-1-staging-test-free-chapter", premium: "chapter-2-staging-test-premium-chapter" };
export const READERS = { free: "reader.free@example.com", granted: "reader.granted@example.com" };
