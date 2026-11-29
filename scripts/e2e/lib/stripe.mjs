// Sandbox-only Stripe helpers for the browser suites: the Stripe CLI's own test-mode login, and Stripe-hosted page
// automation (Checkout). Refuses unless the CLI is logged in to the sandbox named by STRIPE_SANDBOX_ACCOUNT_ID in
// apps/edge/.dev.vars and the Worker's key is a restricted sandbox key. Never --live, never prints a key.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { sleep, SITE, vars } from "./env.mjs";

const SANDBOX = vars.STRIPE_SANDBOX_ACCOUNT_ID ?? "";
if (!/^acct_[A-Za-z0-9]+$/.test(SANDBOX)) throw new Error("Refusing: set STRIPE_SANDBOX_ACCOUNT_ID in apps/edge/.dev.vars (the sandbox's acct_ id)");
if (!/^rk_test_/.test(vars.STRIPE_SECRET_KEY ?? "")) throw new Error("Refusing: the Worker's Stripe key must be a restricted sandbox key (rk_test_)");
// The CLI is often an npm shim (stripe.cmd on Windows), which needs a shell: pass one quoted command line.
const quote = (a) => (/^[A-Za-z0-9_.,:=\/@-]+$/.test(a) ? a : `"${String(a).replace(/"/g, '\\"')}"`);
const run = (args, opts = {}) => spawnSync(["stripe", ...args.map(quote)].join(" "), { encoding: "utf8", shell: true, ...opts });
const cfg = run(["config", "--list"]).stdout ?? "";
if (!cfg.includes(`account_id = '${SANDBOX}'`)) throw new Error("Refusing: the Stripe CLI is not logged in to the staging sandbox (stripe login)");

/** Runs a Stripe CLI API command in test mode and returns its JSON. Destructive commands need "--confirm". */
export function stripe(...args) {
  if (args.includes("--live")) throw new Error("Refusing: live mode");
  const r = run(args, { timeout: 120000 });
  const out = (r.stdout ?? "").trim();
  try {
    const j = JSON.parse(out.startsWith("{") ? out : out.slice(out.indexOf("\n{") + 1)); // DELETE prints a banner first
    if (j.error) throw new Error(`stripe ${args.slice(0, 2).join(" ")}: ${j.error.message}`);
    if (j.livemode === true) throw new Error("Refusing: a live-mode object came back");
    return j;
  } catch (e) {
    if (e.message.startsWith("stripe ") || e.message.startsWith("Refusing")) throw e;
    throw new Error(`stripe ${args.slice(0, 2).join(" ")}: ${(out || r.stderr || "").replace(/(rk|sk)_(test|live)_[A-Za-z0-9]+/g, "<key>").slice(0, 300)}`);
  }
}

export const CARDS = { ok: "4242424242424242", declined: "4000000000000002" };

/** Fills Stripe-hosted Checkout (United States, USD) with a test card and submits, with trusted input events. */
export async function payOnCheckout(page, card) {
  await page.waitFor(`location.host === 'checkout.stripe.com' && document.querySelector('#cardNumber')`, 45000);
  await sleep(1500);
  await page.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'USD'); if (b) b.click(); })()`);
  await sleep(800);
  await page.eval(`(() => { const s = document.querySelector('#billingCountry'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, 'US'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(800);
  await page.eval(`(() => { const c = document.querySelector('#enableStripePass'); if (c && c.checked) c.click(); })()`);
  await page.type("#cardNumber", card);
  await page.type("#cardExpiry", "1234");
  await page.type("#cardCvc", "123");
  await page.type("#billingName", "Staging Test");
  const present = (id) => page.eval(`(() => { const e = document.querySelector('#${id}'); return !!e && e.offsetParent !== null; })()`);
  if (await present("billingAddressLine1")) {
    await page.type("#billingAddressLine1", "1 Test Street");
    await sleep(600);
    await page.pressKey("Escape"); // closes the address autocomplete list (a trusted key)
  }
  if (await present("billingLocality")) await page.type("#billingLocality", "New York");
  await page.type("#billingPostalCode", "10001");
  if (await present("billingAdministrativeArea")) {
    await page.eval(`(() => { const s = document.querySelector('#billingAdministrativeArea'); if (s.tagName === 'SELECT' && !s.value) { const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, 'NY'); s.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
  }
  await page.eval(`document.querySelector('#billingName').focus()`);
  await page.waitFor(`!/Enter address to calculate/.test(document.body.innerText)`, 20000).catch(() => {});
  await sleep(1500);
  const moved = `location.host !== 'checkout.stripe.com' || /declined|card was|insufficient/i.test(document.body.innerText)`;
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.realClick('button[type="submit"]');
    if (page.lastClickCoveredBy) console.log(`note  Checkout submit was covered by ${page.lastClickCoveredBy}`);
    try { await page.waitFor(moved, 20000); return; } catch { /* not submitted yet, or still processing */ }
  }
}

/** Waits for `stripe listen` (logging to logFile) to show deliveries of eventId; returns the HTTP statuses it logged. */
export async function forwarded(logFile, eventId, atLeast = 1, ms = 30000) {
  const t0 = Date.now();
  for (;;) {
    let text = "";
    try { text = readFileSync(logFile, "utf8"); } catch { /* not created yet */ }
    const statuses = text.split(/\r?\n/).filter((l) => l.includes(eventId) && /\[\d{3}\]/.test(l)).map((l) => Number(/\[(\d{3})\]/.exec(l)[1]));
    if (statuses.length >= atLeast || Date.now() - t0 > ms) return statuses;
    await sleep(1000);
  }
}

export const returnedToAccount = `location.origin === ${JSON.stringify(SITE)} && location.pathname === '/account'`;
