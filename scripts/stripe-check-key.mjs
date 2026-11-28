#!/usr/bin/env node
/**
 * Checks the Stripe key in apps/edge/.dev.vars: it must be a SANDBOX
 * RESTRICTED key (rk_test_…) with exactly the access the Worker uses, and no
 * more. Run it yourself after pasting the key into that file:
 *
 *   node scripts/stripe-check-key.mjs            # reads apps/edge/.dev.vars
 *   node scripts/stripe-check-key.mjs path/to/env-file
 *
 * It never prints the key or any part of it, nor Stripe's error messages
 * (they can quote a redacted fragment of the key): only HTTP status codes.
 * It refuses live keys and full-access secret keys outright.
 *
 * Side effects, all in the sandbox: one throwaway Customer (deleted at the end),
 * one Checkout Session (expired immediately) and one Customer portal session
 * (unused; it lapses by itself).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://api.stripe.com";
// Same version the Worker's stripe-node pins and the webhook endpoint uses.
const STRIPE_VERSION = "2026-11-18.endive";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.resolve(ROOT, process.argv[2] ?? "apps/edge/.dev.vars");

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
    fail(
      `Can't read ${path.relative(ROOT, file)}. Copy apps/edge/.dev.vars.example to apps/edge/.dev.vars first.`,
    );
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
if (!key)
  fail(`STRIPE_SECRET_KEY is empty in ${path.relative(ROOT, envFile)}.`);
if (/^(sk|rk)_live_/.test(key)) {
  fail(
    "That is a LIVE key. Remove it from the file now; development uses sandbox keys only. If it was ever shared or committed, roll it in the Stripe Dashboard.",
  );
}
if (key.startsWith("sk_test_")) {
  fail(
    'That is a full-access secret key. Create a restricted key (rk_test_…) instead; see docs/manga-platform.md §2, "Restricted test key".',
  );
}
if (!key.startsWith("rk_test_"))
  fail(
    "STRIPE_SECRET_KEY is not a Stripe restricted test key (expected rk_test_…).",
  );

const price = vars.STRIPE_PRICE_ID ?? "";
const taxMode = vars.STRIPE_TAX_MODE || "managed_payments"; // apps/edge/wrangler.jsonc default

/** Form-encodes [key, value] pairs (Stripe's bracket syntax is written out by the caller). */
async function stripe(method, endpoint, pairs = []) {
  const qs = new URLSearchParams(pairs).toString();
  const url =
    method === "GET" && qs ? `${API}${endpoint}?${qs}` : `${API}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "stripe-version": STRIPE_VERSION,
      ...(method === "GET"
        ? {}
        : { "content-type": "application/x-www-form-urlencoded" }),
    },
    body: method === "GET" ? undefined : qs,
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    // ignore: only the status is reported
  }
  if (res.status === 401)
    throw new Stop(
      "Stripe rejected the key (401). It may be mistyped, deleted or rolled.",
    );
  return { status: res.status, json };
}

const results = [];
function record(kind, label, permission, status, expectAllowed, note = "") {
  const allowed = status >= 200 && status < 300;
  const ok = expectAllowed ? allowed : status === 403;
  results.push({ ok, kind, label, permission, status, note });
  return allowed;
}

let customer = null;
let stopped = null;
try {
  // ── Access the Worker needs ────────────────────────────────────────────────
  const c = await stripe("POST", "/v1/customers", [
    ["description", "EUPHORIA restricted-key check (deleted automatically)"],
    ["metadata[purpose]", "key-check"],
  ]);
  if (record("needs", "Create customers", "Customers: Write", c.status, true))
    customer = c.json.id;

  if (!customer) {
    results.push({
      ok: false,
      kind: "needs",
      label: "Checkout and portal",
      permission: "(needs a customer)",
      status: 0,
      note: "skipped",
    });
  } else if (!/^price_/.test(price)) {
    results.push({
      ok: false,
      kind: "needs",
      label: "Create Checkout Sessions",
      permission: "Checkout Sessions: Write",
      status: 0,
      note: "skipped: STRIPE_PRICE_ID is not set",
    });
  } else {
    const s = await stripe("POST", "/v1/checkout/sessions", [
      ["mode", "subscription"],
      ["customer", customer],
      ["line_items[0][price]", price],
      ["line_items[0][quantity]", "1"],
      ["success_url", "http://localhost:5173/account?checkout=success"],
      ["cancel_url", "http://localhost:5173/premium"],
      ...(taxMode === "managed_payments"
        ? [["managed_payments[enabled]", "true"]]
        : []),
    ]);
    const made = record(
      "needs",
      `Create Checkout Sessions (${taxMode})`,
      "Checkout Sessions: Write",
      s.status,
      true,
      s.status === 400
        ? "400: check STRIPE_PRICE_ID, and that Managed Payments is enabled in the sandbox"
        : "",
    );
    if (made) {
      const x = await stripe(
        "POST",
        `/v1/checkout/sessions/${s.json.id}/expire`,
      );
      record(
        "needs",
        "Expire that session",
        "Checkout Sessions: Write",
        x.status,
        true,
      );
    }
  }

  if (customer) {
    const p = await stripe("POST", "/v1/billing_portal/sessions", [
      ["customer", customer],
      ["return_url", "http://localhost:5173/account"],
    ]);
    record(
      "needs",
      "Open the Customer portal",
      "Customer portal: Write",
      p.status,
      true,
      p.status === 400
        ? "400: save a portal configuration in the sandbox Dashboard first"
        : "",
    );
  }

  const subs = await stripe("GET", "/v1/subscriptions", [
    ["status", "all"],
    ["limit", "1"],
    ["expand[]", "data.items.data.price"],
  ]);
  record(
    "needs",
    "Read subscriptions (with prices)",
    "Subscriptions: Read",
    subs.status,
    true,
  );
  record(
    "needs",
    "Read invoices",
    "Invoices: Read",
    (await stripe("GET", "/v1/invoices", [["limit", "1"]])).status,
    true,
  );
  record(
    "needs",
    "Read charges",
    "Charges: Read",
    (await stripe("GET", "/v1/charges", [["limit", "1"]])).status,
    true,
  );

  // ── Access it must NOT have ────────────────────────────────────────────────
  record(
    "refuses",
    "Read the balance",
    "Balance: None",
    (await stripe("GET", "/v1/balance")).status,
    false,
  );
  record(
    "refuses",
    "Read products",
    "Products: None",
    (await stripe("GET", "/v1/products", [["limit", "1"]])).status,
    false,
  );
  record(
    "refuses",
    "Read payouts",
    "Payouts: None",
    (await stripe("GET", "/v1/payouts", [["limit", "1"]])).status,
    false,
  );
  record(
    "refuses",
    "Read webhook endpoints",
    "Webhook Endpoints: None",
    (await stripe("GET", "/v1/webhook_endpoints", [["limit", "1"]])).status,
    false,
  );
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  stopped = e.message;
} finally {
  if (customer) {
    const d = await stripe("DELETE", `/v1/customers/${customer}`);
    record(
      "needs",
      "Delete that customer again",
      "Customers: Write",
      d.status,
      true,
    );
  }
}

if (stopped) {
  console.error(`\n✗ ${stopped}\n`);
  process.exitCode = 1;
} else {
  report();
}

function report() {
  console.log(
    `\nRestricted sandbox key in ${path.relative(ROOT, envFile)} (the key itself is not shown)\n`,
  );
  for (const r of results) {
    const verdict =
      r.kind === "needs"
        ? r.ok
          ? "allowed"
          : "NOT allowed"
        : r.ok
          ? "refused"
          : "ALLOWED";
    console.log(
      `${r.ok ? "✓" : "✗"} ${r.label.padEnd(44)} ${verdict.padEnd(12)} ${r.permission}${r.status ? `  [${r.status}]` : ""}${r.note ? `  ${r.note}` : ""}`,
    );
  }
  const bad = results.filter((r) => !r.ok);
  if (bad.length === 0) {
    console.log(
      "\nAll good: the key can do what the Worker needs and nothing else that was checked.\n",
    );
  } else {
    console.log(
      `\n${bad.length} problem${bad.length === 1 ? "" : "s"}. Edit the key in the Stripe Dashboard (sandbox → Developers → API keys) so each listed permission matches, then run this again.\n`,
    );
    process.exitCode = 1;
  }
}
