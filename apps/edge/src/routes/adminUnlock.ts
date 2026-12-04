/**
 * Admin unlock: steps 2 and 3 of the admin sign-in (the owner's rule, 2026-12-05).
 *   1. email and password: Supabase Auth, before any of this;
 *   2. the admin's own 7-digit PIN;
 *   3. an 8-digit code emailed to the admin mailbox (ADMIN_CODE_EMAIL).
 *
 * Postgres decides everything (20261205130000_admin_unlock.sql): the PIN check
 * and its lockout, code expiry, tries and rate limits, and is_admin() for this
 * sign-in session. The Worker makes each code, hands the database only its hash
 * (bound to the session), and emails the code. The PIN and the code are never
 * logged or stored in the clear.
 *
 *   POST /api/admin/setup/code   {}                       first time: email a code to set the PIN
 *   POST /api/admin/setup/pin    { code, pin }            set the PIN, unlocked
 *   POST /api/admin/unlock/pin   { pin }                  right PIN: email a code
 *   POST /api/admin/unlock/code  { code }                 right code: unlocked for 8 hours
 *   POST /api/admin/pin          { currentPin, newPin }   change the PIN (unlocked sessions only)
 *   POST /api/admin/lock         {}                       lock this session again
 */
import type { RequestContext } from "../app";
import type { AuthUser } from "../auth";
import type { AdminCodePurpose, AdminStep } from "../db";
import { HttpError, badRequest, forbidden, json, notConfigured, readJson } from "../http";
import { escapeHtml, type Mailer } from "../mailer";
import { sha256Hex } from "./account";

export const PIN_PATTERN = /^[0-9]{7}$/;
const CODE_DIGITS = 8;
/** The largest multiple of 10^8 below 2^32: drawing under it keeps every code equally likely. */
const CODE_DRAW_LIMIT = 4_200_000_000;

/** An 8-digit code, uniformly random. */
export function makeCode(randomBytes: (n: number) => Uint8Array): string {
  for (let i = 0; i < 64; i++) {
    const b = randomBytes(4);
    const n = ((b[0]! << 24) >>> 0) + (b[1]! << 16) + (b[2]! << 8) + b[3]!;
    if (n < CODE_DRAW_LIMIT) return String(n % 10 ** CODE_DIGITS).padStart(CODE_DIGITS, "0");
  }
  throw new Error("random source failed");
}

/** What the database stores for a code: bound to the sign-in session that asked for it. */
export const codeHash = (sessionId: string, code: string): Promise<string> => sha256Hex(`${sessionId}:${code}`);

/** "1234 5678" or "12345678" (spaces and dashes are ignored); null if it isn't 8 digits. */
export function cleanCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v.replace(/[\s-]/g, "");
  return new RegExp(`^[0-9]{${CODE_DIGITS}}$`).test(c) ? c : null;
}

function cleanPin(v: unknown, field = "pin"): string {
  if (typeof v !== "string" || !PIN_PATTERN.test(v)) throw badRequest("invalid_pin", `The ${field === "pin" ? "PIN" : "new PIN"} must be 7 digits.`);
  return v;
}

interface Caller {
  user: AuthUser;
  sessionId: string;
}

async function caller(ctx: RequestContext): Promise<Caller> {
  const user = await ctx.requireUser();
  if (!user.sessionId) throw new HttpError(401, "session_required", "Sign in again to unlock the dashboard.");
  return { user, sessionId: user.sessionId };
}

function mailbox(ctx: RequestContext): { mailer: Mailer; to: string } {
  const mailer = ctx.deps.mailer;
  const to = ctx.cfg.adminCodeEmail;
  if (!mailer || !to) throw notConfigured("Admin email codes");
  return { mailer, to };
}

const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Who asked, from where: so the mailbox owner can tell a request they didn't make. */
function origin(ctx: RequestContext, user: AuthUser): string {
  const ip = ctx.request.headers.get("cf-connecting-ip");
  const country = ctx.country();
  const where = [country, ip].filter(Boolean).join(", ");
  return `${user.email ?? user.id} on ${utc(ctx.nowMs())}${where ? `, from ${where}` : ""}`;
}

async function notify(ctx: RequestContext, subject: string, lines: string[]): Promise<void> {
  const { mailer, to } = mailbox(ctx);
  await mailer.send({
    to,
    subject,
    text: lines.join("\n\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  });
}

/** Security notices go out after the response, and a failed one never fails the request. */
function notifyLater(ctx: RequestContext, subject: string, lines: string[]): void {
  ctx.waitUntil(notify(ctx, subject, lines).catch((e) => console.error("admin notice failed", e)));
}

async function sendCode(ctx: RequestContext, user: AuthUser, code: string, purpose: AdminCodePurpose): Promise<void> {
  const { mailer, to } = mailbox(ctx);
  const spaced = `${code.slice(0, 4)} ${code.slice(4)}`;
  const what = purpose === "setup" ? "set your EUPHORIA admin PIN" : "unlock the EUPHORIA publishing dashboard";
  const lines = [
    `Your code to ${what}:`,
    `It works once, in the browser that asked for it, for 10 minutes.`,
    `Asked for by ${origin(ctx, user)}.`,
    purpose === "setup"
      ? `If that wasn't you, someone has the admin account's password: don't use this code, and change the password.`
      : `If that wasn't you, someone has the admin account's password and PIN: don't use this code. Sign in, change the PIN and the password, and sign out everywhere.`,
  ];
  try {
    await mailer.send({
      to,
      subject: purpose === "setup" ? "EUPHORIA admin PIN setup code" : "EUPHORIA admin code",
      text: [lines[0], spaced, ...lines.slice(1)].join("\n\n"),
      html:
        `<p>${escapeHtml(lines[0]!)}</p>` +
        `<p style="font-size:28px;letter-spacing:4px;font-family:monospace"><b>${spaced}</b></p>` +
        lines.slice(1).map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
    });
  } catch (e) {
    console.error("admin code email failed", e);
    throw new HttpError(502, "email_failed", "The code couldn't be sent. Try again in a minute.");
  }
}

/** Turns a refused step into its HTTP answer. */
function refuse(step: AdminStep, wrong: "pin" | "code"): never {
  switch (step.result) {
    case "not_admin":
      throw forbidden("admin_required", "This account isn't an administrator.");
    case "no_session":
      throw new HttpError(401, "session_expired", "This sign-in has ended. Sign in again.");
    case "no_pin":
      throw new HttpError(409, "pin_not_set", "Set up your admin PIN first.");
    case "pin_exists":
      throw new HttpError(409, "pin_already_set", "An admin PIN is already set. Unlock with it instead.");
    case "bad_pin":
      throw badRequest("invalid_pin", "The PIN must be 7 digits.");
    case "not_unlocked":
      throw forbidden("admin_locked", "Unlock the dashboard first.");
    case "wrong":
      throw new HttpError(403, wrong === "pin" ? "wrong_pin" : "wrong_code",
        wrong === "pin" ? "That PIN isn't right." : "That code isn't right.", { attemptsLeft: step.attempts_left ?? 0 });
    case "locked":
    case "locked_now":
      throw new HttpError(423, "pin_locked", "Too many wrong PINs. The PIN is locked for 15 minutes.",
        { lockedUntil: step.locked_until ?? null });
    case "too_soon":
      throw new HttpError(429, "code_too_soon", "A code was just sent. Wait a minute before asking for another.",
        { retryAfter: step.retry_after ?? 60 });
    case "too_many":
      throw wrong === "code"
        ? new HttpError(410, "code_expired", "Too many wrong tries: that code no longer works. Ask for a new one.")
        : new HttpError(429, "too_many_codes", "Ten codes were sent in the last hour. Try again later.");
    case "expired":
      throw new HttpError(410, "code_expired", "That code has expired or was replaced by a newer one. Ask for a new one.");
    default:
      throw new HttpError(500, "unexpected", "Something went wrong.");
  }
}

/** POST /api/admin/setup/code: the first time only, before a PIN exists. */
export async function setupCode(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-unlock", 20, 10 * 60_000, user.id);
  mailbox(ctx);
  const code = makeCode(ctx.deps.randomBytes);
  const step = await ctx.repo().adminSetupStart(user.id, sessionId, await codeHash(sessionId, code));
  if (step.result !== "ok") refuse(step, "pin");
  await sendCode(ctx, user, code, "setup");
  return json({ sent: true, to: ctx.cfg.adminCodeEmail, expiresAt: step.expires_at ?? null });
}

/** POST /api/admin/setup/pin { code, pin }: the emailed code plus the chosen PIN. */
export async function setupPin(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-code", 30, 10 * 60_000, user.id);
  mailbox(ctx);
  const body = await readJson<{ code?: unknown; pin?: unknown }>(ctx.request);
  const pin = cleanPin(body.pin);
  const code = cleanCode(body.code);
  if (!code) throw badRequest("invalid_code", "The code is 8 digits.");
  const step = await ctx.repo().adminCodeRedeem(user.id, sessionId, "setup", await codeHash(sessionId, code), pin);
  if (step.result !== "ok") refuse(step, "code");
  notifyLater(ctx, "EUPHORIA admin PIN set", [
    `The admin PIN was set by ${origin(ctx, user)}.`,
    `If that wasn't you, someone has the admin account's password and this mailbox. Change both now.`,
  ]);
  return json({ unlocked: true, unlockedUntil: step.unlocked_until ?? null });
}

/** POST /api/admin/unlock/pin { pin }: the right PIN sends a code to the admin mailbox. */
export async function unlockPin(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-unlock", 20, 10 * 60_000, user.id);
  mailbox(ctx);
  const body = await readJson<{ pin?: unknown }>(ctx.request);
  const pin = cleanPin(body.pin);
  const code = makeCode(ctx.deps.randomBytes);
  const step = await ctx.repo().adminUnlockStart(user.id, sessionId, pin, await codeHash(sessionId, code));
  if (step.result === "locked_now") {
    notifyLater(ctx, "EUPHORIA admin PIN locked", [
      `Five wrong admin PINs in a row. The PIN is locked until ${step.locked_until ? utc(Date.parse(step.locked_until)) : "15 minutes from now"}.`,
      `The last try was by ${origin(ctx, user)}.`,
      `If that wasn't you, someone has the admin account's password: change it and sign out everywhere.`,
    ]);
  }
  if (step.result !== "ok") refuse(step, "pin");
  await sendCode(ctx, user, code, "unlock");
  return json({ sent: true, to: ctx.cfg.adminCodeEmail, expiresAt: step.expires_at ?? null });
}

/** POST /api/admin/unlock/code { code }: unlocks this sign-in session for 8 hours. */
export async function unlockCode(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-code", 30, 10 * 60_000, user.id);
  const body = await readJson<{ code?: unknown }>(ctx.request);
  const code = cleanCode(body.code);
  if (!code) throw badRequest("invalid_code", "The code is 8 digits.");
  const step = await ctx.repo().adminCodeRedeem(user.id, sessionId, "unlock", await codeHash(sessionId, code), null);
  if (step.result !== "ok") refuse(step, "code");
  return json({ unlocked: true, unlockedUntil: step.unlocked_until ?? null });
}

/** POST /api/admin/pin { currentPin, newPin }: from an unlocked session. Locks the admin's other sessions. */
export async function changePin(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-unlock", 20, 10 * 60_000, user.id);
  const body = await readJson<{ currentPin?: unknown; newPin?: unknown }>(ctx.request);
  const current = cleanPin(body.currentPin);
  const next = cleanPin(body.newPin, "newPin");
  if (current === next) throw badRequest("same_pin", "Choose a PIN different from the current one.");
  const step = await ctx.repo().adminPinChange(user.id, sessionId, current, next);
  if (step.result !== "ok") refuse(step, "pin");
  if (ctx.deps.mailer && ctx.cfg.adminCodeEmail) {
    notifyLater(ctx, "EUPHORIA admin PIN changed", [
      `The admin PIN was changed by ${origin(ctx, user)}. Every other unlocked session was locked.`,
      `If that wasn't you, someone has the admin account's password and PIN. Change the password now and sign out everywhere.`,
    ]);
  }
  return json({ changed: true });
}

/** POST /api/admin/lock: locks this session's dashboard (the Lock button, and signing out). */
export async function lock(ctx: RequestContext): Promise<Response> {
  const { user, sessionId } = await caller(ctx);
  ctx.rateLimit("admin-lock", 30, 10 * 60_000, user.id);
  await ctx.repo().adminSessionEnd(user.id, sessionId);
  return json({ locked: true });
}
