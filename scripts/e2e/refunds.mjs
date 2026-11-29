// Refunds on staging (Stripe sandbox only). The access policy as built: a refund is recorded for the books
// (billing_refunds, Admin → Overview) and never changes access by itself; access follows the subscription
// (active, trialing or past_due) and grants. To end access with a refund, a person also cancels the subscription in
// Stripe, and the webhook ends access at once. The public refund policy text is still a placeholder for the legal
// review ([refund policy to be confirmed] in legalContent.ts); this suite tests what the code does.
//
// Replays any refund notifications that failed earlier, then refunds two active subscribers (monthly M, annual Y):
// the ones checkout.mjs left in E2E_OUT/state, or else the newest active sandbox subscribers in staging (synthetic
// accounts only; each gets a fresh random password for this run, kept in memory). Refund webhooks need the Worker's
// key to have Charges and Refunds: Read.
import { randomBytes } from "node:crypto";
import { launch } from "./lib/cdp.mjs";
import { CHAPTERS, OUT, SITE, TEST_EMAIL, adminSession, assertSyntheticProject, authAdmin, check, edge, note, passwordToken, rest, shot, sleep, state, summary, vars } from "./lib/env.mjs";
import { stripe } from "./lib/stripe.mjs";

const REFUND_EVENTS = "(refund.created,refund.updated,refund.failed,charge.refund.updated)";
async function until(fn, ms = 60000) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(2000); }
}
const refundRow = (id) => rest(`billing_refunds?stripe_refund_id=eq.${id}&select=user_id,amount,currency,status,livemode`).then((r) => r.json?.[0] ?? null);
async function access(acct) {
  const tok = await passwordToken(acct.email, acct.password);
  const me = await edge("/api/me", tok);
  const man = await edge(`/api/chapters/${CHAPTERS.premium}/manifest`, tok);
  return { premium: me.json?.premium?.active === true, entitled: man.json?.access?.entitled === true, locked: man.json?.access?.lockedPages };
}
const latestCharge = (customer) => stripe("charges", "list", "-d", `customer=${customer}`, "--limit", "1").data[0];

/** Active, not-cancelling sandbox subscribers in staging, newest first: one monthly (M) and one annual (Y). */
async function fromStaging() {
  const subs = (await rest("subscriptions?status=eq.active&livemode=is.false&cancel_at=is.null&cancel_at_period_end=is.false&select=user_id,stripe_subscription_id,stripe_customer_id&order=created_at.desc")).json ?? [];
  const pick = {};
  for (const s of subs) {
    const key = stripe("subscriptions", "retrieve", s.stripe_subscription_id).items.data[0].price.recurring.interval === "year" ? "Y" : "M";
    if (pick[key]) continue;
    const u = (await authAdmin(`admin/users/${s.user_id}`)).json;
    if (!TEST_EMAIL.test(u?.email ?? "")) continue;
    const password = randomBytes(18).toString("base64url");
    if ((await authAdmin(`admin/users/${s.user_id}`, { method: "PUT", body: { password } })).status !== 200) continue;
    pick[key] = { id: s.user_id, email: u.email, password, customer: s.stripe_customer_id, sub: s.stripe_subscription_id };
  }
  return pick.M && pick.Y ? pick : null;
}

await assertSyntheticProject();
let browser;
try {
  // ── 0. The key the Worker uses ────────────────────────────────────────────
  const probe = await fetch("https://api.stripe.com/v1/charges?limit=1", { headers: { authorization: `Bearer ${vars.STRIPE_SECRET_KEY}` } });
  const canRead = probe.status === 200;
  check("the Worker's sandbox key can read charges (Charges: Read), which every refund webhook needs", canRead,
    canRead ? "" : `HTTP ${probe.status}: refund notifications will fail (500) and stay queued for retry until it is granted`);
  const wait = canRead ? 60000 : 20000;

  // ── 1. Replay refund notifications that failed earlier ─────────────────────
  const pending = (await rest(`stripe_events?processed_at=is.null&type=in.${REFUND_EVENTS}&select=event_id,type,attempts`)).json ?? [];
  if (!pending.length) note("no refund notifications were waiting");
  for (const ev of pending) {
    stripe("events", "resend", ev.event_id);
    const row = await until(async () => (await rest(`stripe_events?event_id=eq.${ev.event_id}&select=processed_at,attempts,last_error`)).json?.[0]?.processed_at ? true : null, wait);
    const obj = stripe("events", "retrieve", ev.event_id).data.object;
    const rr = row ? await refundRow(obj.id) : null;
    check(`replayed ${ev.type} (${ev.event_id.slice(-6)}): processed, and the refund it describes is recorded against its account`,
      !!row && !!rr?.user_id && rr.livemode === false, rr ? `${rr.amount} ${rr.currency} ${rr.status}` : "not processed");
  }

  const saved = state.load("checkout");
  const subjects = saved?.M?.customer && saved?.Y?.customer ? saved : await fromStaging();
  if (!subjects) throw new Error("no active monthly and annual sandbox subscribers: run checkout.mjs first");
  const { M, Y } = subjects;
  note(`subscribers: ${subjects === saved ? "from this checkout run" : "the newest active sandbox subscribers in staging"}`);

  // ── 2. Partial refund on an active monthly subscription ────────────────────
  const chM = latestCharge(M.customer);
  const part = stripe("refunds", "create", "-d", `charge=${chM.id}`, "-d", "amount=100", "-d", "reason=requested_by_customer");
  const rPart = await until(() => refundRow(part.id), wait);
  check("partial refund ($1.00 of the monthly charge): recorded by webhook against M, test mode",
    rPart?.user_id === M.id && rPart.amount === 100 && rPart.livemode === false, rPart ? `${rPart.amount} of ${chM.amount} ${rPart.currency}, ${rPart.status}` : "not recorded");
  const a1 = await access(M);
  check("partial refund: M keeps Premium and the premium chapter (a refund alone never changes access)", a1.premium && a1.entitled, JSON.stringify(a1));

  // ── 3. Full refund on an active annual subscription, no cancellation ───────
  const chY = latestCharge(Y.customer);
  const full = stripe("refunds", "create", "-d", `charge=${chY.id}`, "-d", "reason=requested_by_customer");
  const rFull = await until(() => refundRow(full.id), wait);
  check("full refund of the annual charge: recorded against Y for the whole amount",
    rFull?.user_id === Y.id && rFull.amount === chY.amount, rFull ? `${rFull.amount} of ${chY.amount} ${rFull.currency}` : "not recorded");
  const a2 = await access(Y);
  const subY = stripe("subscriptions", "retrieve", Y.sub);
  check("full refund without cancelling: the subscription stays active in Stripe, so Y keeps access (a person decides)",
    subY.status === "active" && a2.premium && a2.entitled, `${subY.status}, ${JSON.stringify(a2)}`);

  // ── 4. Refund the rest and cancel at once: access ends ─────────────────────
  const rest2 = stripe("refunds", "create", "-d", `charge=${chM.id}`, "-d", "reason=requested_by_customer");
  stripe("subscriptions", "cancel", M.sub, "--confirm");
  const ended = await until(async () => (await rest(`subscriptions?stripe_subscription_id=eq.${M.sub}&select=status,ended_at`)).json?.[0]?.status === "canceled", 60000);
  const a3 = await access(M);
  check("the rest refunded and the subscription cancelled in Stripe: Premium ends at once and the premium pages lock",
    ended && !a3.premium && !a3.entitled && a3.locked === 3, JSON.stringify(a3));
  const rRest = await until(() => refundRow(rest2.id), wait);
  check("…and the second refund is recorded too (M refunded in full)", rRest?.amount === chM.amount - 100, rRest ? `${rRest.amount}` : "not recorded");

  // ── 5. What the admin sees ────────────────────────────────────────────────
  browser = await launch({ profileRoot: OUT });
  const pa = await adminSession(browser);
  await pa.goto(`${SITE}/admin`);
  await pa.waitFor(`/Refunds/.test(document.body.innerText)`, 30000);
  await sleep(1500);
  await pa.shot(shot("admin-overview-refunds"));
  const overview = (await pa.text()).replace(/\s+/g, " ");
  check("Admin → Overview shows the refunds figure", /Refunds/.test(overview), overview.match(/Refunds[^A-Z]{0,40}/)?.[0] ?? "");
} catch (e) {
  check("suite completed", false, e.message.slice(0, 700));
} finally {
  if (browser) await browser.close();
  summary();
}
