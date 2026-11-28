#!/usr/bin/env node
/**
 * Checks the Stripe key in apps/edge/.dev.vars: it must be a SANDBOX
 * RESTRICTED key (rk_test_…) with exactly the access the Worker uses, and no
 * more; and the configured prices must be the ones the owner set (Monthly
 * $4.99 and Annual $49.99 USD, before tax, on one product with a tax code).
 *
 *   node scripts/stripe-check-key.mjs            # reads apps/edge/.dev.vars
 *   node scripts/stripe-check-key.mjs path/to/env-file
 *
 * Permission architecture (docs/manga-platform.md §2):
 *   Customers Write · Checkout Sessions Write · Customer portal Write ·
 *   Subscriptions Read · Invoices Read · Charges Read · Products/Prices Read ·
 *   everything else None (notably Refunds, Payment Methods, Disputes, Balance,
 *   Payouts, Webhook Endpoints, and every catalogue write).
 *
 * It never prints the key or any part of it, nor Stripe's error messages
 * (they can quote a redacted fragment of the key): only HTTP statuses and
 * error codes. It refuses live keys and full-access secret keys outright.
 *
 * Side effects, all in the sandbox: one throwaway Customer (deleted at the
 * end), one Checkout Session (expired immediately) and one Customer portal
 * session (unused; it lapses by itself). Every "must be refused" probe is
 * built so that nothing can change even if it were allowed: an empty body
 * (missing required fields) or an id that doesn't exist.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://api.stripe.com";
// Same version the Worker's stripe-node pins and the webhook endpoint uses.
// Keep it: Stripe's sample request pins 2025-03-31.basil, which predates
// integration_identifier (2026-03-25.dahlia and later) and would reject it.
const STRIPE_VERSION = "2026-11-18.endive";
// Must equal CHECKOUT_INTEGRATION_ID in apps/edge/src/billing/provider.ts (a Worker test checks this).
const CHECKOUT_INTEGRATION_ID = "euphoria_premium_hosted_cuhuexdl";
// Stands in for a reader's user id in the checkout probe; no such account exists.
const KEY_CHECK_USER = "00000000-0000-4000-8000-00000000c0de";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.resolve(ROOT, process.argv[2] ?? "apps/edge/.dev.vars");

/** The owner's prices (2026-11-28). Changing them is a business decision, not a config tweak. */
const EXPECTED = {
  monthly: { unit_amount: 499, interval: "month", lookup_key: "euphoria_premium_monthly", label: "Monthly $4.99" },
  yearly: { unit_amount: 4999, interval: "year", lookup_key: "euphoria_premium_yearly", label: "Annual $49.99" },
};

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

/** Stops the checks once requests are in flight (process.exit there can crash Node on Windows). */
class Stop extends Error {}

function readEnv(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    fail(`Can't read ${path.relative(ROOT, file)}. Copy apps/edge/.dev.vars.example to apps/edge/.dev.vars first.`);
  }
  const vars = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    vars[line.slice(0, eq).trim()] = value;
  }
  return vars;
}

const vars = readEnv(envFile);
const key = vars.STRIPE_SECRET_KEY ?? "";
if (!key) fail(`STRIPE_SECRET_KEY is empty in ${path.relative(ROOT, envFile)}.`);
if (/^(sk|rk)_live_/.test(key)) {
  fail("That is a LIVE key. Remove it from the file now; development uses sandbox keys only. If it was ever shared or committed, roll it in the Stripe Dashboard.");
}
if (key.startsWith("sk_test_")) {
  fail('That is a full-access secret key. Create a restricted key (rk_test_…) instead; see docs/manga-platform.md §2, "Restricted test key".');
}
if (!key.startsWith("rk_test_")) fail("STRIPE_SECRET_KEY is not a Stripe restricted test key (expected rk_test_…).");

const monthlyId = vars.STRIPE_PRICE_ID ?? "";
const yearlyId = vars.STRIPE_PRICE_ID_YEARLY ?? "";
const taxMode = vars.STRIPE_TAX_MODE || "managed_payments"; // apps/edge/wrangler.jsonc default

/** Form-encodes [key, value] pairs (Stripe's bracket syntax is written out by the caller). */
async function stripe(method, endpoint, pairs = []) {
  const qs = new URLSearchParams(pairs).toString();
  const url = method === "GET" && qs ? `${API}${endpoint}?${qs}` : `${API}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "stripe-version": STRIPE_VERSION,
      ...(method === "GET" ? {} : { "content-type": "application/x-www-form-urlencoded" }),
    },
    body: method === "GET" ? undefined : qs,
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    // ignore: only the status is reported
  }
  if (res.status === 401) throw new Stop("Stripe rejected the key (401). It may be mistyped, deleted or rolled.");
  return { status: res.status, code: json?.error?.code ?? "", json };
}

const results = [];
function record(kind, label, permission, status, expectAllowed, note = "") {
  // eslint-disable-next-line no-param-reassign
  const allowed = status >= 200 && status < 300;
  // A refusal is a 403. Anything else (200, or 400/404 from a probe that
  // deliberately can't succeed) means the permission was granted.
  const ok = expectAllowed ? allowed : status === 403;
  if (!expectAllowed && !ok && !note) {
    note = "granted: the probe can't succeed, so nothing changed; set this permission to None";
  }
  results.push({ ok, kind, label, permission, status, note });
  return allowed;
}
const catalogue = [];
function verdict(ok, label, detail) {
  catalogue.push({ ok, label, detail });
}

let customer = null;
let stopped = null;
try {
  // ── Access the Worker needs ────────────────────────────────────────────────
  const c = await stripe("POST", "/v1/customers", [
    ["description", "EUPHORIA restricted-key check (deleted automatically)"],
    ["metadata[purpose]", "key-check"],
  ]);
  if (record("needs", "Create customers", "Customers: Write", c.status, true)) customer = c.json.id;

  if (!customer) {
    results.push({ ok: false, kind: "needs", label: "Checkout and portal", permission: "(needs a customer)", status: 0, note: "skipped" });
  } else if (!/^price_/.test(monthlyId)) {
    results.push({ ok: false, kind: "needs", label: "Create Checkout Sessions", permission: "Checkout Sessions: Write", status: 0, note: "skipped: STRIPE_PRICE_ID is not set" });
  } else {
    // The Worker's own request (buildCheckoutParams in apps/edge/src/billing/provider.ts), field for field,
    // so a pass here means Stripe accepts exactly what production will send. Each session is expired at once.
    const workerCheckout = (priceId, trialEnd) => [
      ["mode", "subscription"],
      ["customer", customer],
      ["client_reference_id", KEY_CHECK_USER],
      ["line_items[0][price]", priceId],
      ["line_items[0][quantity]", "1"],
      ["metadata[user_id]", KEY_CHECK_USER],
      ["subscription_data[metadata][user_id]", KEY_CHECK_USER],
      ...(trialEnd ? [["subscription_data[trial_end]", String(trialEnd)]] : []),
      ["success_url", "http://localhost:5173/account?checkout=success"],
      ["cancel_url", "http://localhost:5173/premium"],
      ["integration_identifier", CHECKOUT_INTEGRATION_ID],
      ...(taxMode === "managed_payments"
        ? [["managed_payments[enabled]", "true"]]
        : taxMode === "stripe_tax"
          ? [["automatic_tax[enabled]", "true"], ["billing_address_collection", "required"],
             ["customer_update[address]", "auto"], ["customer_update[name]", "auto"]]
          : []),
    ];
    const probes = [[`Create Checkout Sessions (${taxMode}, monthly)`, monthlyId, null]];
    // Deferred billing, as for a reader with Substack or gift time left: first charge in 30 days.
    if (/^price_/.test(yearlyId)) {
      probes.push(["Create Checkout Sessions (annual, billing deferred)", yearlyId, Math.floor(Date.now() / 1000) + 30 * 86_400]);
    }
    for (const [label, priceId, trialEnd] of probes) {
      const s = await stripe("POST", "/v1/checkout/sessions", workerCheckout(priceId, trialEnd));
      const made = record(
        "needs", label, "Checkout Sessions: Write", s.status, true,
        s.status === 400
          ? `400 ${s.json?.error?.param ?? ""}: ${s.json?.error?.message ?? "check the price ids, and that Managed Payments is enabled in the sandbox"}`
          : "",
      );
      if (made) {
        const x = await stripe("POST", `/v1/checkout/sessions/${s.json.id}/expire`);
        record("needs", "Expire that session", "Checkout Sessions: Write", x.status, true);
      }
    }
  }

  if (customer) {
    const p = await stripe("POST", "/v1/billing_portal/sessions", [
      ["customer", customer],
      ["return_url", "http://localhost:5173/account"],
    ]);
    record("needs", "Open the Customer portal", "Customer portal: Write", p.status, true,
      p.status === 400 ? "400: save a portal configuration in the sandbox Dashboard first" : "");
  }

  const subs = await stripe("GET", "/v1/subscriptions", [
    ["status", "all"], ["limit", "1"], ["expand[]", "data.items.data.price"],
  ]);
  record("needs", "Read subscriptions (with prices)", "Subscriptions: Read", subs.status, true);
  record("needs", "Read invoices", "Invoices: Read", (await stripe("GET", "/v1/invoices", [["limit", "1"]])).status, true);
  record("needs", "Read charges", "Charges: Read", (await stripe("GET", "/v1/charges", [["limit", "1"]])).status, true);

  // ── Read-only catalogue access, and the prices themselves ──────────────────
  const prices = {};
  if (/^price_/.test(monthlyId)) {
    const r = await stripe("GET", `/v1/prices/${monthlyId}`, [["expand[]", "product"]]);
    record("needs", "Read prices (with product)", "Products/Prices: Read", r.status, true);
    if (r.status === 200) prices.monthly = r.json;
  }
  if (/^price_/.test(yearlyId)) {
    const r = await stripe("GET", `/v1/prices/${yearlyId}`, [["expand[]", "product"]]);
    if (r.status === 200) prices.yearly = r.json;
  } else {
    const r = await stripe("GET", "/v1/prices", [
      ["lookup_keys[]", EXPECTED.yearly.lookup_key], ["active", "true"], ["expand[]", "data.product"],
    ]);
    if (r.status === 200 && r.json.data?.[0]) prices.yearly = { ...r.json.data[0], _foundByLookupKey: true };
  }

  for (const plan of ["monthly", "yearly"]) {
    const want = EXPECTED[plan];
    const p = prices[plan];
    if (!p) {
      verdict(false, want.label, plan === "monthly" ? "STRIPE_PRICE_ID not set or unreadable" : "no active price with lookup key " + want.lookup_key);
      continue;
    }
    const problems = [];
    if (!p.active) problems.push("archived");
    if (p.type !== "recurring" || p.recurring?.interval !== want.interval || p.recurring?.interval_count !== 1) {
      problems.push(`bills every ${p.recurring?.interval_count ?? "?"} ${p.recurring?.interval ?? "?"}`);
    }
    if (p.currency !== "usd") problems.push(`currency ${p.currency}`);
    if (p.unit_amount !== want.unit_amount) problems.push(`amount ${(p.unit_amount ?? 0) / 100}`);
    if (p.tax_behavior !== "exclusive") problems.push(`tax_behavior ${p.tax_behavior} (expected exclusive: prices before tax)`);
    if (p.lookup_key !== want.lookup_key) problems.push(`lookup key ${p.lookup_key ?? "none"}`);
    const where = plan === "yearly" && p._foundByLookupKey ? " (found by lookup key; STRIPE_PRICE_ID_YEARLY is not set, so the Worker sells monthly only)" : "";
    verdict(problems.length === 0, want.label, (problems.length ? problems.join("; ") : `${p.id}: ${p.currency.toUpperCase()} ${(p.unit_amount / 100).toFixed(2)} / ${p.recurring.interval}, before tax`) + where);
  }
  const productOf = (p) => (p && typeof p.product === "object" ? p.product : null);
  const prod = productOf(prices.monthly) ?? productOf(prices.yearly);
  if (prices.monthly && prices.yearly) {
    const a = productOf(prices.monthly)?.id, b = productOf(prices.yearly)?.id;
    verdict(a === b, "Both prices on one product", a === b ? a : `${a} and ${b}`);
  }
  if (prod) {
    verdict(prod.active, "Product is active", prod.name ?? prod.id);
    verdict(Boolean(prod.tax_code), "Product tax code",
      prod.tax_code
        ? `${typeof prod.tax_code === "string" ? prod.tax_code : prod.tax_code.id}${(prod.tax_code?.id ?? prod.tax_code) === "txcd_10303002" ? " (provisional: confirm before launch)" : ""}`
        : "missing: Managed Payments needs an eligible tax code");
  }

  // ── Access it must NOT have ────────────────────────────────────────────────
  const refuse = async (label, permission, method, endpoint, pairs) =>
    record("refuses", label, permission, (await stripe(method, endpoint, pairs)).status, false);
  await refuse("Create products", "Products: no Write", "POST", "/v1/products");
  await refuse("Change products", "Products: no Write", "POST", "/v1/products/prod_doesnotexist000000", [["description", "x"]]);
  await refuse("Delete products", "Products: no Write", "DELETE", "/v1/products/prod_doesnotexist000000");
  await refuse("Create prices", "Prices: no Write", "POST", "/v1/prices");
  await refuse("Change prices", "Prices: no Write", "POST", "/v1/prices/price_doesnotexist000000", [["nickname", "x"]]);
  await refuse("Create refunds", "Refunds: None", "POST", "/v1/refunds", [["charge", "ch_doesnotexist000000"]]);
  await refuse("Change subscriptions", "Subscriptions: no Write", "POST", "/v1/subscriptions/sub_doesnotexist000000", [["metadata[x]", "y"]]);
  await refuse("Change charges", "Charges: no Write", "POST", "/v1/charges/ch_doesnotexist000000", [["description", "x"]]);
  await refuse("Change disputes", "Disputes: None", "POST", "/v1/disputes/dp_doesnotexist000000", [["metadata[x]", "y"]]);
  await refuse("Read payment methods", "Payment Methods: None", "GET", "/v1/payment_methods/pm_doesnotexist000000");
  await refuse("Read the balance", "Balance: None", "GET", "/v1/balance");
  await refuse("Read payouts", "Payouts: None", "GET", "/v1/payouts", [["limit", "1"]]);
  await refuse("Read webhook endpoints", "Webhook Endpoints: None", "GET", "/v1/webhook_endpoints", [["limit", "1"]]);
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  stopped = e.message;
} finally {
  if (customer) {
    const d = await stripe("DELETE", `/v1/customers/${customer}`);
    record("needs", "Delete that customer again", "Customers: Write", d.status, true);
  }
}

if (stopped) {
  console.error(`\n✗ ${stopped}\n`);
  process.exitCode = 1;
} else {
  report();
}

function report() {
  console.log(`\nRestricted sandbox key in ${path.relative(ROOT, envFile)} (the key itself is not shown)\n`);
  console.log("Permissions");
  for (const r of results) {
    const v = r.kind === "needs" ? (r.ok ? "allowed" : "NOT allowed") : r.ok ? "refused" : "ALLOWED";
    console.log(`  ${r.ok ? "✓" : "✗"} ${r.label.padEnd(46)} ${v.padEnd(12)} ${r.permission}${r.status ? `  [${r.status}]` : ""}${r.note ? `  ${r.note}` : ""}`);
  }
  console.log("\nPrices");
  for (const c of catalogue) console.log(`  ${c.ok ? "✓" : "✗"} ${c.label.padEnd(28)} ${c.detail}`);
  const bad = [...results, ...catalogue].filter((r) => !r.ok);
  if (bad.length === 0) {
    console.log("\nAll good: the key can do what the Worker needs and nothing else that was checked, and the prices match.\n");
  } else {
    console.log(
      `\n${bad.length} problem${bad.length === 1 ? "" : "s"}. Fix permissions in the Stripe Dashboard (sandbox → Developers → API keys → the key → Edit), and prices in the Product catalogue, then run this again.\n`,
    );
    process.exitCode = 1;
  }
}
