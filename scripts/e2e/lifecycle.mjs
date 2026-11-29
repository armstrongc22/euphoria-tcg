// Subscription lifecycle on a Stripe test clock (sandbox only): renewal, plan change, cancellation in the billing
// portal (access until it ends, shown on the account page and in Admin → Subscribers), expiry, and out-of-order
// redelivery of an old event. Refunds have their own suite (refunds.mjs). Needs `stripe listen` (README).
import { randomBytes } from "node:crypto";
import { launch } from "./lib/cdp.mjs";
import { CHAPTERS, OUT, READERS, SEED_PW, SITE, STRIPE_LOG as LOG, adminSession, assertSyntheticProject, check, edge, login, passwordToken, rest, runId, shot, sleep, state as saved, summary, siteAccount } from "./lib/env.mjs";
import { stripe, CARDS, payOnCheckout, forwarded, returnedToAccount } from "./lib/stripe.mjs";

await assertSyntheticProject();
const run = runId();
const DAY = 86400;
const state = { run };

async function until(label, fn, ms = 90000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) { last = await fn(); if (last) return last; await sleep(2000); }
  throw new Error(`timed out: ${label}`);
}
async function advance(clock, to) {
  stripe("test_helpers", "test_clocks", "advance", clock, "-d", `frozen_time=${to}`);
  return until("test clock ready", async () => { const c = stripe("test_helpers", "test_clocks", "retrieve", clock); return c.status === "ready" ? c : null; }, 180000);
}
const subRow = async (id) => (await rest(`subscriptions?user_id=eq.${id}&select=stripe_subscription_id,status,billing_interval,unit_amount,current_period_start,current_period_end,cancel_at_period_end,cancel_at,ended_at`)).json?.[0];

const browser = await launch({ profileRoot: OUT });
try {
  // ── A subscriber whose Stripe customer lives on a test clock ──────────────
  const C = await siteAccount(browser, `sub-clock-${run}@example.com`, randomBytes(18).toString("base64url"));
  state.C = C;
  const t0 = Math.floor(Date.now() / 1000);
  const clock = stripe("test_helpers", "test_clocks", "create", "-d", `frozen_time=${t0}`, "-d", `name=staging-lifecycle-${run}`);
  state.clock = clock.id;
  const cus = stripe("customers", "create", "-d", `email=${C.email}`, "-d", `test_clock=${clock.id}`, "-d", `metadata[user_id]=${C.id}`);
  const link = await rest("billing_customers", { method: "POST", body: { user_id: C.id, livemode: false, stripe_customer_id: cus.id } });
  check("setup: sandbox customer on a test clock, linked to the account as the Worker would", link.status === 201 && cus.test_clock === clock.id);

  const p = await browser.context("clock subscriber");
  await p.goto(`${SITE}/account/login?next=%2Fpremium`);
  await login(p, C.email, C.password);
  await p.waitFor(`location.pathname === '/premium' && [...document.querySelectorAll('button')].some((b) => /^Subscribe/.test(b.innerText.trim()) && !b.disabled)`);
  await p.clickText("button", "Subscribe");
  await payOnCheckout(p, CARDS.ok);
  await p.waitFor(returnedToAccount, 60000);
  const s0 = await until("subscription stored", async () => { const s = await subRow(C.id); return s?.status === "active" ? s : null; });
  check("subscribe: Checkout reused the linked test-clock customer; subscription active, monthly", s0.billing_interval === "month" && (await rest(`billing_customers?user_id=eq.${C.id}&select=stripe_customer_id`)).json.length === 1);
  state.sub = s0.stripe_subscription_id;

  // ── Renewal ───────────────────────────────────────────────────────────────
  const firstEnd = Date.parse(s0.current_period_end) / 1000;
  await advance(clock.id, firstEnd + DAY);
  const s1 = await until("renewal synced", async () => { const s = await subRow(C.id); return Date.parse(s?.current_period_start) / 1000 >= firstEnd - 60 ? s : null; });
  const inv1 = (await rest(`billing_invoices?user_id=eq.${C.id}&select=status,amount_paid,billing_reason&order=period_start`)).json ?? [];
  check("renewal (clock +1 month): new period synced, a second paid invoice (subscription_cycle)", s1.status === "active" && inv1.filter((i) => i.status === "paid").length >= 2 && inv1.some((i) => i.billing_reason === "subscription_cycle"), JSON.stringify(inv1.map((i) => [i.billing_reason, i.status, i.amount_paid])));
  const me1 = await edge("/api/me", await passwordToken(C.email, C.password));
  check("renewal: Premium still active", me1.json?.premium?.active === true);

  // ── Plan change: monthly → annual ─────────────────────────────────────────
  const yearly = stripe("prices", "list", "-d", "lookup_keys[]=euphoria_premium_yearly").data[0];
  const sub = stripe("subscriptions", "retrieve", s0.stripe_subscription_id);
  let changed = null;
  try {
    changed = stripe("subscriptions", "update", sub.id, "-d", `items[0][id]=${sub.items.data[0].id}`, "-d", `items[0][price]=${yearly.id}`, "-d", "proration_behavior=always_invoice");
  } catch (e) { console.log(`note  plan change refused by Stripe: ${e.message.slice(0, 200)}`); }
  if (changed) {
    const s2 = await until("plan change synced", async () => { const s = await subRow(C.id); return s?.billing_interval === "year" ? s : null; });
    check("plan change (monthly → annual): synced from the webhook as year, $49.99, still active", s2.unit_amount === 4999 && s2.status === "active");
  } else check("plan change (monthly → annual)", false, "Stripe refused the update");

  // ── Billing portal: cancel at period end ──────────────────────────────────
  const portal = await edge("/api/billing/portal", await passwordToken(C.email, C.password), { method: "POST" });
  check("billing portal: the Worker opens a Stripe portal session for this customer", portal.status === 200 && /^https:\/\/billing\.stripe\.com\//.test(portal.json?.url ?? ""), `HTTP ${portal.status} ${portal.json?.error ?? ""}`);
  const noPortal = await edge("/api/billing/portal", await passwordToken(READERS.free, SEED_PW), { method: "POST" });
  check("billing portal: refused for a reader with no billing account (404)", noPortal.status === 404, `HTTP ${noPortal.status}`);
  await p.goto(`${SITE}/account`);
  await p.waitFor(`[...document.querySelectorAll('button')].some((b) => /Manage billing/i.test(b.innerText))`);
  await p.clickText("button", "Manage billing");
  await p.waitFor(`location.host === 'billing.stripe.com'`, 30000);
  await p.waitFor(`/EUPHORIA Premium/i.test(document.body.innerText)`, 30000);
  await p.shot(shot("portal"));
  check("billing portal: opened from the account page, shows EUPHORIA Premium", true);
  await p.realClickText("a, button", "Cancel subscription");
  await p.waitFor(`/Continue to cancellation|Review your changes/.test(document.body.innerText)`, 20000);
  await sleep(800);
  if (await p.eval(`[...document.querySelectorAll('a, button')].some((e) => e.offsetParent && /Continue to cancellation/.test(e.innerText))`)) {
    await p.realClickText("a, button", "Continue to cancellation");
    await sleep(2000);
  }
  await p.realClick('button[data-test="confirm"]');
  const s3 = await until("cancellation synced", async () => { const s = await subRow(C.id); return s?.cancel_at_period_end || s?.cancel_at ? s : null; });
  const me3 = await edge("/api/me", await passwordToken(C.email, C.password));
  check("cancel in the portal (reason step, then confirm): end synced; Premium stays active until then",
    s3.status === "active" && me3.json?.premium?.active === true && me3.json.premium.subscription?.cancelAt === s3.cancel_at,
    `cancel_at_period_end=${s3.cancel_at_period_end}, cancel_at=${s3.cancel_at}`);
  await p.goto(`${SITE}/account`);
  await p.waitFor(`/Ends on|Ending at the end/.test(document.body.innerText)`, 20000).catch(() => {});
  await p.shot(shot("account-cancelling"));
  const acct = (await p.text()).replace(/\s+/g, " ");
  check("account page says when Premium ends and no longer says it renews", /Ends on/.test(acct) && !/Renews on/.test(acct), acct.match(/Ends on [^.]*\./)?.[0]?.slice(0, 160) ?? acct.match(/Renews on [^.]*\./)?.[0] ?? "");

  // ── Admin → Subscribers shows the same cancellation ──────────────────────
  const pa = await adminSession(browser);
  await pa.goto(`${SITE}/admin/subscribers`);
  await pa.waitFor(`document.querySelector('input[type="search"]')`);
  await pa.fill('input[type="search"]', C.email);
  await pa.clickText("button", "Search");
  await pa.waitFor(`document.body.innerText.includes(${JSON.stringify(C.email)})`, 20000);
  await sleep(500);
  const rowText = await pa.eval(`(() => { const td = [...document.querySelectorAll('td')].find((t) => t.innerText.includes(${JSON.stringify(C.email)})); return td ? td.closest('tr').innerText : ''; })()`);
  await pa.shot(shot("admin-subscribers-cancelling"));
  check("Admin → Subscribers: the portal cancellation reads 'Ends <date>', not 'Period ends' (admin_find_users returns cancel_at)",
    /Ends /.test(rowText) && !/Period ends/.test(rowText), rowText.replace(/s+/g, " ").slice(0, 160));
  await pa.close();

  // ── Expiry ────────────────────────────────────────────────────────────────
  const endAt = Date.parse(s3.cancel_at ?? s3.current_period_end) / 1000;
  await advance(clock.id, endAt + DAY);
  const s5 = await until("expiry synced", async () => { const s = await subRow(C.id); return s?.status === "canceled" ? s : null; });
  const tok5 = await passwordToken(C.email, C.password);
  const me5 = await edge("/api/me", tok5);
  const man5 = await edge(`/api/chapters/${CHAPTERS.premium}/manifest`, tok5);
  check("expiry (clock past the period end): subscription canceled, Premium off, premium pages locked again",
    s5.ended_at && me5.json?.premium?.active === false && man5.json?.access?.entitled === false && man5.json.access.lockedPages === 3);

  // ── Out-of-order: an old event delivered after the newer state ────────────
  const old = (stripe("events", "list", "--limit", "100", "-d", "type=customer.subscription.created").data ?? []).find((e) => e.data?.object?.customer === cus.id);
  const before = await subRow(C.id);
  stripe("events", "resend", old.id);
  const st = await forwarded(LOG, old.id, 2, 45000);
  await sleep(2000);
  const after = await subRow(C.id);
  check("out-of-order: the old customer.subscription.created (status active) redelivered after expiry is acknowledged and does not revive the subscription",
    st.at(-1) === 200 && old.data.object.status !== "canceled" && after.status === "canceled" && after.ended_at === before.ended_at, `deliveries ${st.join(",")}, old status ${old.data.object.status}, now ${after.status}`);
} catch (e) {
  check("script completed", false, e.message.slice(0, 700));
} finally {
  saved.save("lifecycle", state);
  await browser.close();
  summary();
}
