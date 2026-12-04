// @vitest-environment node
/**
 * The Worker's half of the admin unlock (routes/adminUnlock.ts): the PIN, then
 * an 8-digit code emailed to the admin mailbox. The database rules themselves
 * are proven in packages/core/test/admin-unlock.rls.test.ts; the fake repo here
 * mirrors them.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { cleanCode, codeHash, makeCode } from "../src/routes/adminUnlock";
import { ADMIN, USER, harness, sessionFor, tok, type Harness } from "./fakes";

const PIN = "4815162";
const MAILBOX = "admin@euphoria.test";
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

/** The 8-digit code in the newest email. */
function lastCode(h: Harness): string {
  const m = h.mailer.sent.at(-1)!;
  expect(m.to).toBe(MAILBOX);
  return /\b(\d{4}) (\d{4})\b/.exec(m.text)!.slice(1).join("");
}

const post = async (h: Harness, path: string, token: string | undefined, body: unknown = {}) => {
  const res = await h.call("POST", path, { token, body });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const upload = (h: Harness, token: string) =>
  h.call("PUT", "/api/admin/assets?kind=page&filename=001.webp&width=1600&height=2400", {
    token, raw: WEBP, headers: { "content-type": "image/webp" },
  });

describe("codes", () => {
  it("are 8 uniform digits, and the database only ever sees their session-bound hash", async () => {
    let i = 0;
    const seq = [new Uint8Array([0xff, 0xff, 0xff, 0xff]), new Uint8Array([0, 0, 0, 42])];
    expect(makeCode(() => seq[i++]!)).toBe("00000042"); // 2^32 - 1 is redrawn
    const codes = new Set(Array.from({ length: 200 }, () => makeCode((n) => crypto.getRandomValues(new Uint8Array(n)))));
    expect([...codes].every((c) => /^\d{8}$/.test(c))).toBe(true);
    expect(codes.size).toBeGreaterThan(195);
    expect(await codeHash("s", "12345678")).not.toBe(await codeHash("t", "12345678"));
    expect(cleanCode("1234 5678")).toBe("12345678");
    expect(cleanCode("1234-5678")).toBe("12345678");
    expect(cleanCode("1234567")).toBeNull();
    expect(cleanCode(12345678)).toBeNull();
  });
});

describe("admin unlock routes", () => {
  let h: Harness;
  beforeEach(() => { h = harness(); });

  it("need a signed-in admin with a session, and a configured mailbox", async () => {
    expect((await post(h, "/api/admin/unlock/pin", undefined, { pin: PIN })).status).toBe(401);
    expect(await post(h, "/api/admin/unlock/pin", tok(USER), { pin: PIN })).toMatchObject({ status: 403, body: { error: "admin_required" } });
    expect(await post(h, "/api/admin/unlock/pin", tok(ADMIN, "aal1", "none"), { pin: PIN }))
      .toMatchObject({ status: 401, body: { error: "session_required" } });
    const noMailbox = harness({ ADMIN_CODE_EMAIL: "" });
    expect(await post(noMailbox, "/api/admin/setup/code", tok(ADMIN))).toMatchObject({ status: 503, body: { error: "not_configured" } });
    expect((await noMailbox.call("GET", "/api/admin/status", { token: tok(ADMIN) })).status).toBe(200);
    expect(await (await noMailbox.call("GET", "/api/admin/status", { token: tok(ADMIN) })).json()).toEqual({ isAdmin: false, adminCodes: false });
    expect(await (await h.call("GET", "/api/admin/status", { token: tok(ADMIN) })).json()).toEqual({ isAdmin: false, adminCodes: true });
    expect(h.mailer.sent).toHaveLength(0);
  });

  it("first time: an emailed code and a chosen PIN unlock this session, and only this one", async () => {
    expect((await upload(h, tok(ADMIN))).status).toBe(403);
    expect(await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).toMatchObject({ status: 409, body: { error: "pin_not_set" } });
    expect(await post(h, "/api/admin/setup/code", tok(ADMIN))).toMatchObject({ status: 200, body: { sent: true, to: MAILBOX } });
    const mail = h.mailer.sent.at(-1)!;
    expect(mail.subject).toBe("EUPHORIA admin PIN setup code");
    expect(mail.text).toContain("aaaa@example.com");
    expect(mail.text).toContain("from US");
    const code = lastCode(h);
    // Only the session-bound hash is stored.
    expect(h.repo.codes.at(-1)!.hash).toBe(await codeHash(sessionFor(ADMIN), code));
    expect(JSON.stringify(h.repo.codes)).not.toContain(code);

    expect(await post(h, "/api/admin/setup/pin", tok(ADMIN), { code, pin: "123" })).toMatchObject({ status: 400, body: { error: "invalid_pin" } });
    expect(await post(h, "/api/admin/setup/pin", tok(ADMIN), { code: "00000000", pin: PIN }))
      .toMatchObject({ status: 403, body: { error: "wrong_code", attemptsLeft: 4 } });
    const ok = await post(h, "/api/admin/setup/pin", tok(ADMIN), { code: `${code.slice(0, 4)} ${code.slice(4)}`, pin: PIN });
    expect(ok).toMatchObject({ status: 200, body: { unlocked: true } });
    expect(h.mailer.sent.at(-1)!.subject).toBe("EUPHORIA admin PIN set");
    expect(h.mailer.sent.map((m) => m.text).join()).not.toContain(PIN);

    expect((await upload(h, tok(ADMIN))).status).toBe(201);
    expect((await upload(h, tok(ADMIN, "aal1", sessionFor(ADMIN, 2)))).status).toBe(403);
    expect(await (await h.call("GET", "/api/admin/status", { token: tok(ADMIN) })).json()).toEqual({ isAdmin: true, adminCodes: true });
    // Setup is once.
    h.clock.now += 61_000;
    expect(await post(h, "/api/admin/setup/code", tok(ADMIN, "aal1", sessionFor(ADMIN, 2))))
      .toMatchObject({ status: 409, body: { error: "pin_already_set" } });
  });

  it("later: the PIN sends a code; the code unlocks; a code from another session doesn't", async () => {
    h.repo.pins.set(ADMIN, { pin: PIN, failed: 0, lockedUntil: 0 });
    const laptop = tok(ADMIN);
    const phone = tok(ADMIN, "aal1", sessionFor(ADMIN, 2));
    expect(await post(h, "/api/admin/unlock/pin", laptop, { pin: PIN })).toMatchObject({ status: 200, body: { sent: true } });
    expect(h.mailer.sent.at(-1)!.subject).toBe("EUPHORIA admin code");
    const code = lastCode(h);
    expect(await post(h, "/api/admin/unlock/code", phone, { code })).toMatchObject({ status: 410, body: { error: "code_expired" } });
    expect((await upload(h, phone)).status).toBe(403);
    expect(await post(h, "/api/admin/unlock/code", laptop, { code: "12" })).toMatchObject({ status: 400, body: { error: "invalid_code" } });
    expect(await post(h, "/api/admin/unlock/code", laptop, { code })).toMatchObject({ status: 200, body: { unlocked: true } });
    expect((await upload(h, laptop)).status).toBe(201);
    // Spent.
    expect((await post(h, "/api/admin/unlock/code", laptop, { code })).status).toBe(410);
    // Lock ends it.
    expect(await post(h, "/api/admin/lock", laptop)).toMatchObject({ status: 200, body: { locked: true } });
    expect((await upload(h, laptop)).status).toBe(403);
  });

  it("wrong PINs count down, then lock it and alert the mailbox; a malformed PIN spends nothing", async () => {
    h.repo.pins.set(ADMIN, { pin: PIN, failed: 0, lockedUntil: 0 });
    expect(await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: "12345" })).toMatchObject({ status: 400, body: { error: "invalid_pin" } });
    expect(h.repo.pins.get(ADMIN)!.failed).toBe(0);
    for (let left = 4; left >= 1; left--) {
      expect(await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: "0000000" }))
        .toMatchObject({ status: 403, body: { error: "wrong_pin", attemptsLeft: left } });
    }
    expect(h.mailer.sent).toHaveLength(0);
    const locked = await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: "0000000" });
    expect(locked).toMatchObject({ status: 423, body: { error: "pin_locked" } });
    expect(typeof locked.body["lockedUntil"]).toBe("string");
    const alert = h.mailer.sent.at(-1)!;
    expect(alert.to).toBe(MAILBOX);
    expect(alert.subject).toBe("EUPHORIA admin PIN locked");
    expect(alert.text).toContain("aaaa@example.com");
    expect((await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).status).toBe(423);
    h.clock.now += 15 * 60_000 + 1000;
    expect((await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).status).toBe(200);
  });

  it("one code a minute; a dead code after five wrong tries", async () => {
    h.repo.pins.set(ADMIN, { pin: PIN, failed: 0, lockedUntil: 0 });
    expect((await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).status).toBe(200);
    const soon = await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN });
    expect(soon).toMatchObject({ status: 429, body: { error: "code_too_soon" } });
    expect(soon.body["retryAfter"]).toBeGreaterThan(0);
    const code = lastCode(h);
    for (let left = 4; left >= 1; left--) {
      expect((await post(h, "/api/admin/unlock/code", tok(ADMIN), { code: "99999999" })).body).toMatchObject({ attemptsLeft: left });
    }
    expect(await post(h, "/api/admin/unlock/code", tok(ADMIN), { code: "99999999" })).toMatchObject({ status: 410, body: { error: "code_expired" } });
    expect((await post(h, "/api/admin/unlock/code", tok(ADMIN), { code })).status).toBe(410);
    // Ten minutes.
    h.clock.now += 61_000;
    expect((await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).status).toBe(200);
    const late = lastCode(h);
    h.clock.now += 10 * 60_000 + 1000;
    expect((await post(h, "/api/admin/unlock/code", tok(ADMIN), { code: late })).status).toBe(410);
  });

  it("a failed email says so, instead of claiming the code went out", async () => {
    h.repo.pins.set(ADMIN, { pin: PIN, failed: 0, lockedUntil: 0 });
    h.mailer.send = async () => { throw new Error("smtp down"); };
    expect(await post(h, "/api/admin/unlock/pin", tok(ADMIN), { pin: PIN })).toMatchObject({ status: 502, body: { error: "email_failed" } });
  });

  it("changing the PIN needs this session unlocked and the current PIN; other sessions lock", async () => {
    h.repo.pins.set(ADMIN, { pin: PIN, failed: 0, lockedUntil: 0 });
    const laptop = tok(ADMIN);
    const phone = tok(ADMIN, "aal1", sessionFor(ADMIN, 2));
    const change = (token: string, currentPin: string, newPin: string) => post(h, "/api/admin/pin", token, { currentPin, newPin });
    expect(await change(laptop, PIN, "7777777")).toMatchObject({ status: 403, body: { error: "admin_locked" } });
    h.repo.unlock(ADMIN);
    h.repo.unlock(ADMIN, sessionFor(ADMIN, 2));
    expect(await change(laptop, PIN, PIN)).toMatchObject({ status: 400, body: { error: "same_pin" } });
    expect(await change(laptop, PIN, "77")).toMatchObject({ status: 400, body: { error: "invalid_pin" } });
    expect(await change(laptop, "0000000", "7777777")).toMatchObject({ status: 403, body: { error: "wrong_pin", attemptsLeft: 4 } });
    expect(await change(laptop, PIN, "7777777")).toMatchObject({ status: 200, body: { changed: true } });
    expect(h.mailer.sent.at(-1)!.subject).toBe("EUPHORIA admin PIN changed");
    expect(h.mailer.sent.at(-1)!.text).not.toContain("7777777");
    expect((await upload(h, laptop)).status).toBe(201);
    expect((await upload(h, phone)).status).toBe(403);
  });
});
