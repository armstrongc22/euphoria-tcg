// Sandbox checkout on staging: subscribe gating, monthly and annual Checkout with immediate access on return,
// a declined card, cancel-back, and duplicate and forged webhook deliveries. Stripe test mode only; synthetic
// accounts. Needs `stripe listen` forwarding to the Worker and logging to E2E_STRIPE_LOG (README).
import { randomBytes } from "node:crypto";
import { launch } from "./lib/cdp.mjs";
import { CHAPTERS, OUT, READERS, SEED_PW, SITE, STRIPE_LOG as LOG, assertSyntheticProject, check, edge, login, passwordToken, rest, runId, shot, sleep, state as saved, summary, siteAccount } from "./lib/env.mjs";
import { stripe, CARDS, payOnCheckout, forwarded, returnedToAccount } from "./lib/stripe.mjs";

await assertSyntheticProject();
const run = runId();
const pw = () => randomBytes(18).toString("base64url");
const state = { run };

async function subscribeInBrowser(browser, acct, plan, card, vp = {}) {
  const p = await browser.context(`${acct.email} ${plan}`, vp);
  await p.goto(`${SITE}/account/login?next=%2Fpremium`);
  await login(p, acct.email, acct.password);
  await p.waitFor(`location.pathname === '/premium' && [...document.querySelectorAll('button')].some((b) => /^Subscribe/.test(b.innerText.trim()) && !b.disabled)`);
  await p.eval(`document.querySelector('input[name="premium-plan"][value="${plan}"]').click()`);
  await p.waitFor(`document.querySelector('input[name="premium-plan"][value="${plan}"]').checked`);
  await p.clickText("button", "Subscribe");
  await payOnCheckout(p, card);
  return p;
}

const browser = await launch({ profileRoot: OUT });
try {
  // ── Gating, straight to the Worker ────────────────────────────────────────
  const unverified = { email: `sub-unverified-${run}@example.com`, password: pw() };
  await siteAccount(browser, unverified.email, unverified.password, { verify: false });
  const g1 = await edge("/api/billing/checkout", await passwordToken(unverified.email, unverified.password), { method: "POST", body: { plan: "monthly" } });
  check("checkout refused before the email is verified (403 email_not_verified)", g1.status === 403 && g1.json?.error === "email_not_verified", `HTTP ${g1.status} ${g1.json?.error}`);
  const g2 = await edge("/api/billing/checkout", null, { method: "POST", body: { plan: "monthly" } });
  check("checkout refused when signed out (401)", g2.status === 401, `HTTP ${g2.status}`);
  const G = { email: `sub-granted-${run}@example.com`, password: pw() };
  await rest("access_grants", { method: "POST", body: { email: G.email, kind: "gift", reason: "staging checkout gating test", reference: `sub-G-${run}` } });
  await siteAccount(browser, G.email, G.password);
  const g3 = await edge("/api/billing/checkout", await passwordToken(G.email, G.password), { method: "POST", body: { plan: "monthly" } });
  check("checkout refused for a verified reader who already has Premium through a grant (409 already_premium)", g3.status === 409 && g3.json?.error === "already_premium", `HTTP ${g3.status} ${g3.json?.error}`);
  const g4 = await edge("/api/billing/checkout", await passwordToken(READERS.free, SEED_PW), { method: "POST", body: { plan: "weekly" } });
  check("an unknown plan is refused (400)", g4.status === 400, `HTTP ${g4.status} ${g4.json?.error}`);

  // ── Monthly, desktop ──────────────────────────────────────────────────────
  const M = await siteAccount(browser, `sub-monthly-${run}@example.com`, pw());
  state.M = M;
  const pm = await subscribeInBrowser(browser, M, "monthly", CARDS.ok);
  await pm.waitFor(returnedToAccount, 60000);
  await pm.waitFor(`/EUPHORIA PREMIUM/i.test(document.body.innerText) && !/Loading/.test(document.querySelector('main')?.innerText ?? '')`, 30000).catch(() => {});
  const meM = await edge("/api/me", await pm.token());
  check("monthly: back on /account with Premium active at once (from the subscription)", meM.json?.premium?.active === true && meM.json.premium.source === "subscription", JSON.stringify({ a: meM.json?.premium?.active, s: meM.json?.premium?.source }));
  check("monthly: the one-shot ?checkout and session_id params were cleared from the address bar", !/checkout=|session_id=/.test(await pm.url()));
  await pm.shot(shot("checkout-monthly-return"));
  const subM = (await rest(`subscriptions?user_id=eq.${M.id}&select=stripe_subscription_id,stripe_customer_id,status,billing_interval,unit_amount,currency,livemode,current_period_end`)).json?.[0];
  check("monthly: subscription stored active, month, $4.99 USD, test mode", subM?.status === "active" && subM.billing_interval === "month" && subM.unit_amount === 499 && subM.currency === "usd" && subM.livemode === false);
  state.M.sub = subM?.stripe_subscription_id; state.M.customer = subM?.stripe_customer_id;
  const bc = (await rest(`billing_customers?user_id=eq.${M.id}&select=stripe_customer_id,livemode`)).json?.[0];
  check("monthly: one Stripe customer recorded for the account, test mode", bc?.stripe_customer_id === subM?.stripe_customer_id && bc.livemode === false);
  const cus = stripe("customers", "retrieve", subM.stripe_customer_id);
  check("monthly: the Stripe customer carries the account id in metadata", cus.metadata?.user_id === M.id && cus.email === M.email);
  await sleep(4000);
  const invM = (await rest(`billing_invoices?user_id=eq.${M.id}&select=stripe_invoice_id,status,amount_paid,currency,billing_country`)).json ?? [];
  check("monthly: the paid first invoice arrived by webhook", invM.some((i) => i.status === "paid" && i.amount_paid >= 499), JSON.stringify(invM.map((i) => [i.status, i.amount_paid, i.currency, i.billing_country])));
  const again = await edge("/api/billing/checkout", await pm.token(), { method: "POST", body: { plan: "yearly" } });
  check("monthly subscriber can't start a second checkout (409 already_subscribed)", again.status === 409 && again.json?.error === "already_subscribed", `HTTP ${again.status} ${again.json?.error}`);

  // ── Duplicate delivery of the same event ──────────────────────────────────
  const evts = stripe("events", "list", "--limit", "30", "-d", "type=checkout.session.completed").data ?? [];
  const evM = evts.find((e) => e.data?.object?.customer === subM.stripe_customer_id);
  const firstStatuses = await forwarded(LOG, evM.id, 1);
  const row0 = (await rest(`stripe_events?event_id=eq.${evM.id}&select=processed_at,attempts,last_error`)).json?.[0];
  check("webhook: checkout.session.completed delivered once and processed (200)", firstStatuses.includes(200) && row0?.processed_at && !row0.last_error, `attempts ${row0?.attempts}`);
  stripe("events", "resend", evM.id);
  const statuses = await forwarded(LOG, evM.id, 2);
  const row1 = (await rest(`stripe_events?event_id=eq.${evM.id}&select=processed_at,attempts,last_error`)).json?.[0];
  const subsAfter = (await rest(`subscriptions?user_id=eq.${M.id}&select=stripe_subscription_id`)).json ?? [];
  check("webhook: a duplicate delivery of the same event is acknowledged (200) and not applied twice",
    statuses.length >= 2 && statuses.every((s) => s === 200) && row1?.processed_at === row0?.processed_at && subsAfter.length === 1, `deliveries ${statuses.join(",")}, attempts ${row0?.attempts}→${row1?.attempts}`);
  const forged = await edge("/api/stripe/webhook", null, { method: "POST", body: { id: "evt_forged", type: "customer.subscription.deleted" }, headers: { "stripe-signature": "t=1,v1=deadbeef" } });
  check("webhook: an unsigned or forged delivery is refused (400)", forged.status === 400, `HTTP ${forged.status}`);

  // ── Annual, phone ─────────────────────────────────────────────────────────
  const Y = await siteAccount(browser, `sub-annual-${run}@example.com`, pw());
  state.Y = Y;
  const py = await subscribeInBrowser(browser, Y, "yearly", CARDS.ok, { mobile: true });
  await py.waitFor(returnedToAccount, 60000);
  const meY = await edge("/api/me", await py.token());
  check("annual (phone): back on /account with Premium active at once", meY.json?.premium?.active === true && meY.json.premium.source === "subscription");
  await py.shot(shot("checkout-annual-return-phone"));
  const subY = (await rest(`subscriptions?user_id=eq.${Y.id}&select=stripe_subscription_id,stripe_customer_id,status,billing_interval,unit_amount`)).json?.[0];
  check("annual: subscription stored active, year, $49.99", subY?.status === "active" && subY.billing_interval === "year" && subY.unit_amount === 4999);
  state.Y.sub = subY?.stripe_subscription_id; state.Y.customer = subY?.stripe_customer_id;
  const manY = await edge(`/api/chapters/${CHAPTERS.premium}/manifest`, await py.token());
  check("annual: the premium chapter unlocks immediately (all 5 pages signed)", manY.json?.access?.entitled === true && manY.json.pages.every((x) => x.url));

  // ── Declined card, then back to the site ──────────────────────────────────
  const D = await siteAccount(browser, `sub-declined-${run}@example.com`, pw());
  state.D = D;
  const pd = await subscribeInBrowser(browser, D, "monthly", CARDS.declined);
  await pd.waitFor(`/declined/i.test(document.body.innerText)`, 45000);
  check("declined card: Stripe Checkout shows the decline and stays on the payment page", (await pd.eval("location.host")) === "checkout.stripe.com");
  await pd.shot(shot("checkout-declined"));
  const meD = await edge("/api/me", await passwordToken(D.email, D.password));
  const subD = (await rest(`subscriptions?user_id=eq.${D.id}&select=status`)).json ?? [];
  check("declined card: no Premium, no active subscription", meD.json?.premium?.active === false && !subD.some((s) => s.status === "active"), JSON.stringify(subD));
  await pd.waitFor(`document.querySelector('a[data-testid="business-link"]')`, 15000).catch(() => {});
  const linkHref = await pd.eval(`document.querySelector('a[data-testid="business-link"]')?.getAttribute('href') ?? null`);
  const sessD = (stripe("checkout", "sessions", "list", "--limit", "10").data ?? []).find((c) => c.customer_details?.email === D.email || c.customer_email === D.email);
  const backHref = linkHref ?? sessD?.cancel_url ?? null;
  check("declined card: the session's Back link / cancel URL is the site's /premium?checkout=cancelled, and the session stays unpaid",
    backHref === `${SITE}/premium?checkout=cancelled` && sessD?.payment_status === "unpaid" && sessD?.status === "open", `${linkHref ? "link" : "session"}: ${backHref}`);
  await pd.goto(backHref); // the user following Back (Stripe ignores automated clicks on it after a decline)
  await pd.waitFor(`location.origin === ${JSON.stringify(SITE)} && location.pathname === '/premium'`, 30000);
  await pd.waitText("Checkout was cancelled");
  check("declined card: the back link returns to /premium with 'Checkout was cancelled, and you haven't been charged'", true);

  for (const p of [pm, py, pd]) {
    const errs = p.consoleErrors.filter((e) => e && !/Failed to load resource|stripe\.com|hcaptcha|m\.stripe/i.test(e));
    if (errs.length) console.log(`note  console errors (${p.name}): ${errs.slice(0, 2).join(" | ").slice(0, 300)}`);
  }
} catch (e) {
  check("script completed", false, e.message.slice(0, 700));
} finally {
  saved.save("checkout", state);
  await browser.close();
  summary();
}
