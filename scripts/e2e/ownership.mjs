// Registration, login, email ownership, password recovery and unauthorized access, through the real site
// (site → Worker with its dev outbox → staging Supabase). Every account here registers through the site's own
// sign-up form. Supabase "Confirm email" is OFF (as in production), so Supabase never checks the mailbox: the
// Worker's own verification email is what proves ownership, and these checks show it still does.
import { randomBytes, createHash } from "node:crypto";
import { launch } from "./lib/cdp.mjs";
import {
  OUT, SITE, SB, ANON, CHAPTERS, assertSyntheticProject, authAdmin, authAs, check, edge, login, note, outboxLink,
  outboxSize, registerThroughSite, rest, signedUpAs, runId, shot, signIn, summary, userIdByEmail,
} from "./lib/env.mjs";

const run = runId();
const pw = () => randomBytes(18).toString("base64url");
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const asUser = (token) => ({ ...ANON, Authorization: `Bearer ${token}` });
const session = (page) => page.eval(`(() => { for (const k of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(k)) { try { const s = JSON.parse(localStorage.getItem(k)); return { access: s.access_token, refresh: s.refresh_token }; } catch {} } return null; })()`);
const jwtPayload = (t) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString("utf8"));

async function registered(page, who, acct, label) {
  const before = await outboxSize();
  await registerThroughSite(page, acct);
  await signedUpAs(page, acct.email);
  acct.id = await userIdByEmail(acct.email);
  const u = (await authAdmin(`admin/users/${acct.id}`)).json;
  check(`${label}: registered through /account/signup and landed signed in on /account`, !!acct.id && u?.email === acct.email,
    `provider ${u?.app_metadata?.provider}, confirmed by Supabase without a mailbox check: ${!!u?.email_confirmed_at}`);
  acct.mail = await outboxLink(acct.email, { after: before });
  return acct;
}

await assertSyntheticProject();
const browser = await launch({ profileRoot: OUT });
const pages = [];
const ctx = async (name, opts) => { const p = await browser.context(name, opts); pages.push(p); return p; };
try {
  // ── 0. Auth settings ──────────────────────────────────────────────────────
  const settings = (await authAs("settings", null)).json ?? {};
  if (!check("staging auth: Confirm email is OFF (mailer_autoconfirm), as in production", settings.mailer_autoconfirm === true, `mailer_autoconfirm=${settings.mailer_autoconfirm}`)) {
    throw new Error("stopping: with Confirm email ON, Supabase refuses site sign-ups of reserved test addresses, and staging must match production (docs/staging.md step 4)");
  }
  check("staging auth: sign-ups are open", settings.disable_signup === false);

  const A = { email: `own-a-${run}@example.com`, password: pw(), nickname: "Tester A" };
  const B = { email: `own-b-${run}@example.com`, password: pw(), nickname: "Tester B" };
  const P = { email: `own-phone-${run}@example.com`, password: pw() };
  const V = { email: `own-v-${run}@example.com` }; // an address whose owner hasn't registered yet
  const W = `own-w-${run}@example.com`; // an address someone else owns
  for (const [who, email] of [["A", A.email], ["V", V.email], ["W", W]]) {
    const g = await rest("access_grants", { method: "POST", body: { email, kind: "gift", reason: "staging ownership test", reference: `own-${who}-${run}` } });
    check(`setup: a gift grant waiting for ${who}'s address`, g.status === 201 && g.json?.[0]?.user_id === null, `HTTP ${g.status}`);
  }

  // ── 1. Registration through the site ──────────────────────────────────────
  const pa = await ctx("A");
  await registered(pa, "A", A, "A (desktop)");
  await pa.shot(shot("register-account-page"));
  const ra = (await rest(`reader_accounts?user_id=eq.${A.id}&select=display_name,email_verified_at`)).json?.[0];
  check("A: the nickname from the form was saved; the address is not verified yet", ra?.display_name === A.nickname && ra.email_verified_at === null);
  check("A: sign-up sent the Worker's verification email at once (dev outbox), linking to the site", !!A.mail && A.mail.link.startsWith(`${SITE}/account/verify?token=`), A.mail?.subject ?? "no message");
  const tok = (await rest(`email_verification_tokens?user_id=eq.${A.id}&select=token_hash,email,used_at,expires_at`)).json ?? [];
  check("A: only the SHA-256 of the token is stored, bound to A's account and address",
    tok.length === 1 && tok[0].token_hash === sha256(A.mail.token) && tok[0].email === A.email && tok[0].used_at === null);
  const ttlH = (Date.parse(tok[0]?.expires_at) - Date.now()) / 3.6e6;
  check("A: the link expires in 24 hours", ttlH > 23.5 && ttlH <= 24.01, `${ttlH.toFixed(2)} h`);
  const meA0 = await edge("/api/me", (await session(pa)).access);
  check("A: signed in, but not verified and no Premium (the waiting grant is not A's yet)", meA0.json?.emailVerified === false && meA0.json?.premium?.active === false);
  const co = await edge("/api/billing/checkout", (await session(pa)).access, { method: "POST", body: { plan: "monthly" } });
  check("A: checkout refused until the address is verified (403 email_not_verified)", co.status === 403 && co.json?.error === "email_not_verified", `HTTP ${co.status}`);

  const pp = await ctx("P (phone)", { mobile: true });
  await registered(pp, "P", P, "P (phone)");
  await pp.shot(shot("register-phone"));

  // Someone registers an address that already has an account.
  const px = await ctx("second registration of A's address");
  const intruderPw = pw();
  await registerThroughSite(px, { email: A.email, password: intruderPw });
  await px.waitText("An account with that email already exists", 20000);
  const stillA = await signIn(A.email, A.password);
  const notIntruder = await signIn(A.email, intruderPw);
  check("registering an existing address: the site says it exists and offers sign-in or reset; nobody is signed in",
    (await px.token()) === null, "Supabase answers 'already registered' (a known account-existence signal, same as production)");
  check("…and A's account is untouched: A's password still works, the second password doesn't", stillA.status === 200 && notIntruder.status === 400);

  // Invalid forms create nothing.
  const pv = await ctx("invalid sign-up");
  const bad = `own-bad-${run}@example.com`;
  await pv.goto(`${SITE}/account/signup`);
  await pv.waitFor(`document.querySelector('input[name="new-password"]')`);
  await pv.fill('input[name="email"]', bad);
  await pv.fill('input[name="new-password"]', "short");
  await pv.fill('input[name="confirm-password"]', "different");
  await pv.clickText("button", "Create account");
  await pv.waitFor(`document.querySelectorAll('[aria-invalid="true"], .pf-error, [role="alert"]').length > 0`, 10000).catch(() => {});
  check("an invalid sign-up (short, mismatched password, terms not accepted) is stopped by the form; no account is created",
    (await userIdByEmail(bad)) === null && (await pv.eval("location.pathname")) === "/account/signup");

  // ── 2. Login ──────────────────────────────────────────────────────────────
  const pl = await ctx("login");
  await pl.goto(`${SITE}/account/login?next=%2Faccount`);
  await login(pl, A.email, "not-the-password");
  await pl.waitText("That email and password don't match");
  await pl.goto(`${SITE}/account/login?next=%2Faccount`);
  await login(pl, `nobody-${run}@example.com`, "not-the-password");
  await pl.waitText("That email and password don't match");
  check("login: a wrong password and an unknown address get the same message (no account-existence signal)", (await pl.token()) === null);
  await pl.goto(`${SITE}/account/login?next=%2Faccount`);
  await login(pl, A.email, A.password);
  await pl.waitFor(`location.pathname === '/account' && document.body.innerText.includes(${JSON.stringify(A.email)})`);
  check("login: the right password signs in and returns to /account", true);
  await pl.clickText("button", "Sign out");
  await pl.waitFor(`!document.body.innerText.includes(${JSON.stringify(A.email)}) || location.pathname !== '/account'`, 15000);
  await pl.goto(`${SITE}/account`);
  await pl.waitFor(`location.pathname === '/account/login'`, 15000);
  check("sign out: the session is gone, and /account sends a signed-out visitor to sign in", (await pl.token()) === null);

  // ── 3. Email ownership ────────────────────────────────────────────────────
  const pb = await ctx("B");
  await registered(pb, "B", B, "B");
  await pb.goto(A.mail.link);
  await pb.waitText("Confirm my email");
  check("B on A's link: the page names B's own address before anything is spent", (await pb.text()).includes(B.email));
  await pb.clickText("button", "Confirm my email");
  await pb.waitText("sent for a different EUPHORIA account");
  await pb.shot(shot("verify-wrong-account"));
  const unspent = (await rest(`email_verification_tokens?user_id=eq.${A.id}&select=used_at`)).json?.[0];
  const raAB = (await rest(`reader_accounts?user_id=in.(${A.id},${B.id})&select=email_verified_at`)).json ?? [];
  check("B on A's link: refused as the wrong account; A's token stays unspent and neither account is verified",
    unspent?.used_at === null && raAB.every((r) => r.email_verified_at === null));
  const viaApi = await edge("/api/account/verification/confirm", (await session(pb)).access, { method: "POST", body: { token: A.mail.token } });
  check("B on A's token through the API: 403 wrong_account", viaApi.status === 403 && viaApi.json?.error === "wrong_account", `HTTP ${viaApi.status}`);

  const pc = await ctx("A, second browser, signed out");
  await pc.goto(A.mail.link);
  await pc.waitText("Sign in to the account you created");
  check("signed out on A's link: it asks to sign in instead of confirming", !(await pc.text()).includes("Confirm my email"));
  await pc.clickText("a", "Sign in to confirm");
  await login(pc, A.email, A.password);
  await pc.waitFor(`location.pathname === '/account/verify' && document.body.innerText.includes('Confirm my email')`);
  await pc.clickText("button", "Confirm my email");
  await pc.waitText("Your email is confirmed");
  await pc.shot(shot("verify-confirmed"));
  check("A: confirmed after signing in, and the token left the address bar", !(await pc.url()).includes("token="));
  const raA = (await rest(`reader_accounts?user_id=eq.${A.id}&select=email_verified_at,verified_email`)).json?.[0];
  const gA = (await rest(`access_grants?reference=eq.own-A-${run}&select=user_id,claimed_at`)).json?.[0];
  const meA = await edge("/api/me", (await session(pc)).access);
  check("A: the verified address is recorded, the token is spent, and the grant waiting for A's address is now A's",
    raA?.verified_email === A.email && !!raA.email_verified_at && gA?.user_id === A.id && !!gA.claimed_at && meA.json?.premium?.source === "grant");

  await pc.goto(A.mail.link);
  await pc.clickText("button", "Confirm my email");
  await pc.waitText("expired or was already used");
  const replay = await edge("/api/account/verification/confirm", (await session(pc)).access, { method: "POST", body: { token: A.mail.token } });
  const guess = await edge("/api/account/verification/confirm", (await session(pb)).access, { method: "POST", body: { token: randomBytes(32).toString("base64url") } });
  const noAuth = await edge("/api/account/verification/confirm", null, { method: "POST", body: { token: A.mail.token } });
  check("a spent link, a guessed token and a request without a session are refused (410, 410, 401)",
    replay.status === 410 && guess.status === 410 && noAuth.status === 401, `${replay.status}, ${guess.status}, ${noAuth.status}`);
  const first = await edge("/api/account/verification", (await session(pp)).access, { method: "POST" });
  const resend = await edge("/api/account/verification", (await session(pp)).access, { method: "POST" });
  check("a second verification email within a minute is refused (429)", resend.status === 429, `then ${first.status}, ${resend.status}`);

  // ── 4. A squatter registers someone else's address (possible because Supabase doesn't check the mailbox) ──
  const ps = await ctx("squatter");
  const S = { email: V.email, password: pw() };
  await registered(ps, "S", S, "squatter registers V's address through the site");
  V.id = S.id;
  const sTok = await session(ps);
  const meS = await edge("/api/me", sTok.access);
  const coS = await edge("/api/billing/checkout", sTok.access, { method: "POST", body: { plan: "monthly" } });
  const gV0 = (await rest(`access_grants?reference=eq.own-V-${run}&select=user_id`)).json?.[0];
  check("squatter: signed in, but unverified, no Premium, checkout refused, and V's waiting grant stays unclaimed",
    meS.json?.emailVerified === false && meS.json?.premium?.active === false && coS.status === 403 && gV0?.user_id === null);
  check("squatter: the verification email went to V's mailbox, which the squatter can't read", !!S.mail);
  await pb.goto(S.mail.link); // V's owner opens it while signed in to another account
  await pb.clickText("button", "Confirm my email");
  await pb.waitText("sent for a different EUPHORIA account");
  check("V's owner clicking it while signed in elsewhere verifies nobody", (await edge("/api/me", sTok.access)).json?.emailVerified === false);

  // V's owner takes the account back with password recovery (Supabase's email, which only the mailbox owner gets).
  const gen = await authAdmin("admin/generate_link", { method: "POST", body: { type: "recovery", email: V.email, redirect_to: `${SITE}/account/update-password` } });
  const action = gen.json?.action_link ?? gen.json?.properties?.action_link;
  const po = await ctx("V's owner");
  await po.goto(action);
  await po.waitFor(`document.querySelector('input[name="new-password"]')`);
  const ownerPw = pw();
  await po.fill('input[name="new-password"]', ownerPw);
  await po.fill('input[name="confirm-password"]', ownerPw);
  await po.click('form button[type="submit"]');
  await po.waitFor(`/password (has been |is )?(updated|changed|saved)/i.test(document.body.innerText)`);
  const refreshS = await authAs("token?grant_type=refresh_token", null, { method: "POST", body: { refresh_token: sTok.refresh } });
  const oldPwS = await signIn(V.email, S.password);
  check("owner recovers V: the squatter's session can no longer be refreshed and the squatter's password stops working",
    refreshS.status >= 400 && oldPwS.status === 400, `refresh HTTP ${refreshS.status}, old password HTTP ${oldPwS.status}`);
  const lingering = await edge("/api/me", sTok.access);
  const leftMin = Math.round((jwtPayload(sTok.access).exp * 1000 - Date.now()) / 60000);
  note(`the squatter's last access token (a signed JWT) is ${lingering.status === 200 ? "still accepted" : `refused (${lingering.status})`} by the Worker until it expires, in ${leftMin} min at most (Supabase JWT expiry; the Worker checks signature and expiry, not the session)`);
  // The verification email the squatter's sign-up sent is still in V's mailbox, unspent, and bound to this account.
  await po.goto(S.mail.link);
  await po.waitText("Confirm my email");
  await po.clickText("button", "Confirm my email");
  await po.waitText("Your email is confirmed");
  const gV1 = (await rest(`access_grants?reference=eq.own-V-${run}&select=user_id`)).json?.[0];
  check("owner of V: verifies with the email in V's mailbox and receives the grant waiting for V", gV1?.user_id === V.id);

  // ── 5. Email change with Confirm email OFF (any client can call this) ──────
  const tokA = (await signIn(A.email, A.password)).access;
  const chg = await authAs("user", tokA, { method: "PUT", body: { email: W } });
  const after = (await authAdmin(`admin/users/${A.id}`)).json;
  const applied = after?.email === W;
  note(`A asks Supabase to change its address to W: ${applied ? "applied at once (no confirmation, because Confirm email is OFF)" : `pending confirmation (HTTP ${chg.status})`}`);
  const tokA2 = applied ? (await signIn(W, A.password)).access : tokA;
  const meW = await edge("/api/me", tokA2);
  const gW = (await rest(`access_grants?reference=eq.own-W-${run}&select=user_id`)).json?.[0];
  const coW = await edge("/api/billing/checkout", tokA2, { method: "POST", body: { plan: "monthly" } });
  check("after changing its address to W (owned by someone else), A is no longer verified, W's waiting grant stays unclaimed, checkout is refused",
    meW.json?.emailVerified === false && gW?.user_id === null && coW.status === 403, `verified ${meW.json?.emailVerified}, grant ${gW?.user_id}, checkout ${coW.status}`);
  await authAdmin(`admin/users/${A.id}`, { method: "PUT", body: { email: A.email, email_confirm: true } });

  // ── 6. Password recovery through the site ─────────────────────────────────
  const pr = await ctx("recovery request");
  for (const email of [B.email, `nobody-${run}@example.com`]) {
    await pr.goto(`${SITE}/account/reset`);
    await pr.fill('input[name="email"]', email);
    await pr.click('form button[type="submit"]');
    await pr.waitText("If an account exists for that email");
  }
  check("reset page: the same neutral message for a registered and an unknown address", true,
    "Supabase's built-in sender mails team addresses only; real delivery needs custom SMTP (docs/email-delivery.md)");
  const genB = await authAdmin("admin/generate_link", { method: "POST", body: { type: "recovery", email: B.email, redirect_to: `${SITE}/account/update-password` } });
  const linkB = genB.json?.action_link ?? genB.json?.properties?.action_link;
  const pf = await ctx("B's mailbox");
  await pf.goto(linkB);
  await pf.waitFor(`document.querySelector('input[name="new-password"]')`);
  check("recovery link lands on the site's /account/update-password (redirect allow-list)", (await pf.url()).startsWith(`${SITE}/account/update-password`));
  const newB = pw();
  await pf.fill('input[name="new-password"]', newB);
  await pf.fill('input[name="confirm-password"]', newB);
  await pf.click('form button[type="submit"]');
  await pf.waitFor(`/password (has been |is )?(updated|changed|saved)/i.test(document.body.innerText)`);
  const oldB = await signIn(B.email, B.password);
  const nowB = await signIn(B.email, newB);
  check("B: the recovery link set a new password; the old one no longer signs in", oldB.status === 400 && nowB.status === 200, `old ${oldB.status}, new ${nowB.status}`);
  B.password = newB;
  const pg = await ctx("B's mailbox, link reused");
  await pg.goto(linkB);
  await pg.waitText("This password reset link has expired");
  check("the recovery link works once: reused, it shows no form and creates no session",
    !(await pg.eval(`!!document.querySelector('input[name="new-password"]')`)) && (await pg.token()) === null);
  const evil = await authAdmin("admin/generate_link", { method: "POST", body: { type: "recovery", email: B.email, redirect_to: "https://attacker.invalid/steal" } });
  const hop = await fetch(evil.json?.action_link ?? evil.json?.properties?.action_link, { redirect: "manual" });
  const loc = (hop.headers.get("location") ?? "").split("#")[0];
  check("a recovery link with a foreign redirect falls back to the Site URL (http://localhost:5173), never the foreign host",
    hop.status >= 300 && hop.status < 400 && !loc.startsWith("https://attacker.invalid") && loc.startsWith("http://localhost:5173"), `→ ${loc}`);

  // ── 7. Unauthorized account access ────────────────────────────────────────
  const tA = (await signIn(A.email, A.password)).access;
  const tB = nowB.access;
  for (const table of ["reader_accounts", "subscriptions", "billing_customers", "billing_invoices", "access_grants",
                       "manga_reading_progress", "manga_bookmarks", "email_verification_tokens"]) {
    const r = await rest(`${table}?select=user_id&user_id=eq.${B.id}`, { headers: asUser(tA) });
    check(`A can't read B's ${table} through the Data API`, (r.status === 200 && Array.isArray(r.json) && r.json.length === 0) || r.status === 401 || r.status === 403, `HTTP ${r.status}, ${Array.isArray(r.json) ? r.json.length : "-"} rows`);
  }
  const ch1 = (await rest(`manga_chapters?slug=eq.${CHAPTERS.free}&select=id`)).json?.[0]?.id;
  const wr = await rest("manga_reading_progress", { method: "POST", headers: asUser(tA), body: { user_id: B.id, chapter_id: ch1, last_page: 1, max_page: 1 } });
  const pt = await rest(`reader_accounts?user_id=eq.${B.id}`, { method: "PATCH", headers: asUser(tA), body: { display_name: "hijacked" } });
  const bName = (await rest(`reader_accounts?user_id=eq.${B.id}&select=display_name`)).json?.[0]?.display_name;
  const patched = Array.isArray(pt.json) ? pt.json.length : 0;
  check("A can't write B's reading progress or change B's profile", wr.status >= 400 && patched === 0 && bName === B.nickname, `insert HTTP ${wr.status}, profile update HTTP ${pt.status} (${patched} rows)`);
  const rpc = await rest("rpc/admin_find_users", { method: "POST", headers: asUser(tA), body: { p_query: "", p_livemode: false } });
  check("a reader can't call the admin search (admin_find_users)", rpc.status === 401 || rpc.status === 403, `HTTP ${rpc.status}`);
  const [h, p, s] = tA.split(".");
  const forged = [h, Buffer.from(JSON.stringify({ ...jwtPayload(tA), sub: B.id })).toString("base64url"), s].join(".");
  const fw = await edge("/api/me", forged);
  const junk = await edge("/api/me", "not-a-token");
  const none = await edge("/api/me", null);
  check("the Worker refuses A's token edited to name B, a garbage token and no token (401)", fw.status === 401 && junk.status === 401 && none.status === 401, `${fw.status}, ${junk.status}, ${none.status}`);
  const fr = await rest(`reader_accounts?select=user_id&user_id=eq.${B.id}`, { headers: asUser(forged) });
  check("Supabase refuses the same edited token", fr.status === 401 || (Array.isArray(fr.json) && fr.json.length === 0), `HTTP ${fr.status}`);
  await pc.goto(`${SITE}/admin`);
  await pc.waitText("You don't have access to this page.", 20000);
  await pc.shot(shot("admin-denied"));
  check("a signed-in reader opening /admin is refused", true);
  const portalA = await edge("/api/billing/portal", tA, { method: "POST" });
  check("a reader with no billing account can't open a billing portal (404)", portalA.status === 404, `HTTP ${portalA.status}`);

  for (const page of pages) {
    const errs = page.consoleErrors.filter((e) => e && !/Failed to load resource/.test(e));
    if (errs.length) note(`console errors in ${page.name}: ${errs.slice(0, 3).join(" | ").slice(0, 300)}`);
  }
} catch (e) {
  check("suite completed", false, e.message.slice(0, 700));
} finally {
  await rest(`access_grants?reference=like.own-*-${run}&revoked_at=is.null`, { method: "PATCH", body: { revoked_at: new Date().toISOString() } });
  await browser.close();
  summary();
}
