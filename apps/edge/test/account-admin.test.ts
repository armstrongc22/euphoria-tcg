// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/routes/account";
import { ADMIN, USER, adminTok, harness, tok, type Harness } from "./fakes";

describe("GET /api/me", () => {
  it("requires sign-in and reports verification, admin, premium and billing state", async () => {
    const h = harness();
    expect((await h.call("GET", "/api/me")).status).toBe(401);
    const me: any = await (await h.call("GET", "/api/me", { token: tok(USER) })).json();
    expect(me).toMatchObject({
      user: { id: USER }, emailVerified: false, admin: { isAdmin: false },
      premium: { active: false, subscription: null, grant: null }, billing: { checkoutEnabled: true, livemode: false, hasCustomer: false, plans: ["monthly"] },
    });
    const admin: any = await (await h.call("GET", "/api/me", { token: adminTok(h) })).json();
    expect(admin.admin).toEqual({ isAdmin: true });
    expect(me.emailVerificationAvailable).toBe(true);
  });

  it("says when verification email can't be sent (no email sender configured)", async () => {
    const h = harness();
    h.deps.mailer = null;
    const me: any = await (await h.call("GET", "/api/me", { token: tok(USER) })).json();
    expect(me).toMatchObject({ emailVerified: false, emailVerificationAvailable: false });
    expect((await h.call("POST", "/api/account/verification", { token: tok(USER) })).status).toBe(503);
  });
});

describe("email verification", () => {
  let h: Harness;
  beforeEach(() => { h = harness(); });

  it("emails a one-time link, stores only the token hash, and verifies on confirm", async () => {
    const res = await h.call("POST", "/api/account/verification", { token: tok(USER) });
    expect(await res.json()).toEqual({ sent: true });
    const mail = h.mailer.sent[0]!;
    expect(mail.to).toBe("1111@example.com");
    const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
    expect(h.repo.tokens[0]!.token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(h.repo.tokens)).not.toContain(token);

    // Signed out, or signed in as anyone else (e.g. the mailbox owner, when an
    // impostor registered their address): refused, and the link stays usable.
    expect((await h.call("POST", "/api/account/verification/confirm", { body: { token } })).status).toBe(401);
    const other = await h.call("POST", "/api/account/verification/confirm", { token: tok(ADMIN), body: { token } });
    expect(other.status).toBe(403);
    expect(await other.json()).toMatchObject({ error: "wrong_account" });

    const ok = await h.call("POST", "/api/account/verification/confirm", { token: tok(USER), body: { token } });
    expect(await ok.json()).toMatchObject({ verified: true });
    const reuse = await h.call("POST", "/api/account/verification/confirm", { token: tok(USER), body: { token } });
    expect(reuse.status).toBe(410);

    const me: any = await (await h.call("GET", "/api/me", { token: tok(USER) })).json();
    expect(me.emailVerified).toBe(true);
  });

  it("throttles resends and rejects malformed or expired tokens", async () => {
    await h.call("POST", "/api/account/verification", { token: tok(USER) });
    const again = await h.call("POST", "/api/account/verification", { token: tok(USER) });
    expect(again.status).toBe(429);

    expect((await h.call("POST", "/api/account/verification/confirm", { token: tok(USER), body: { token: "x" } })).status).toBe(400);
    const token = /token=([A-Za-z0-9_-]+)/.exec(h.mailer.sent[0]!.text)![1]!;
    h.clock.now += 25 * 60 * 60 * 1000;
    expect((await h.call("POST", "/api/account/verification/confirm", { token: tok(USER), body: { token } })).status).toBe(410);
  });

  it("dev outbox is available only in development with the log mailer", async () => {
    expect((await h.call("GET", "/api/dev/outbox")).status).toBe(200);
    const staging = harness({ ENVIRONMENT: "staging" });
    expect((await staging.call("GET", "/api/dev/outbox")).status).toBe(404);
  });
});

const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

describe("admin uploads", () => {
  let h: Harness;
  beforeEach(() => { h = harness(); });

  const upload = (token: string | undefined, bytes: Uint8Array = WEBP, type = "image/webp", kind = "page") =>
    h.call("PUT", `/api/admin/assets?kind=${kind}&filename=001.webp&width=1600&height=2400`, {
      token, raw: bytes, headers: { "content-type": type },
    });

  it("requires an unlocked administrator (PIN + emailed code); an authenticator session alone isn't one", async () => {
    expect((await upload(undefined)).status).toBe(401);
    expect((await upload(tok(USER, "aal2"))).status).toBe(403);
    expect((await upload(tok(ADMIN, "aal1"))).status).toBe(403);
    expect((await upload(tok(ADMIN, "aal2"))).status).toBe(403);
    expect((await upload(adminTok(h))).status).toBe(201);
    // Unlocked in one session only: the admin's other browser is still locked.
    expect((await upload(tok(ADMIN, "aal1", "5e551002-0000-4000-8000-aaaaaaaaaaaa"))).status).toBe(403);
  });

  it("stores the object under a server-chosen key and records its metadata", async () => {
    const res = await upload(adminTok(h));
    const { asset }: any = await res.json();
    expect(asset).toMatchObject({ kind: "page", content_type: "image/webp", width: 1600, height: 2400, created_by: ADMIN, original_filename: "001.webp" });
    expect(asset.r2_key).toMatch(/^page\/[0-9a-f-]{36}\.webp$/);
    expect(h.store.objects.has(asset.r2_key)).toBe(true);
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects spoofed types, unsupported types and bad kinds", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    expect((await upload(adminTok(h), jpegBytes, "image/webp")).status).toBe(400);
    expect((await upload(adminTok(h), WEBP, "image/svg+xml")).status).toBe(400);
    expect((await upload(adminTok(h), WEBP, "image/webp", "script")).status).toBe(400);
    for (const kind of ["", "constructor", "__proto__", "toString", "BLOG"]) {
      expect((await upload(adminTok(h), WEBP, "image/webp", kind)).status, kind).toBe(400);
    }
    expect(h.store.objects.size).toBe(0);
  });

  it("accepts blog images with the same checks, under blog/ keys, up to 15 MiB", async () => {
    expect((await upload(tok(ADMIN, "aal1"), WEBP, "image/webp", "blog")).status).toBe(403);
    const res = await upload(adminTok(h), WEBP, "image/webp", "blog");
    expect(res.status).toBe(201);
    const { asset }: any = await res.json();
    expect(asset).toMatchObject({ kind: "blog", content_type: "image/webp", created_by: ADMIN });
    expect(asset.r2_key).toMatch(/^blog\/[0-9a-f-]{36}\.webp$/);
    expect(h.store.objects.has(asset.r2_key)).toBe(true);

    expect((await upload(adminTok(h), new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/webp", "blog")).status).toBe(400);
    expect((await upload(adminTok(h), WEBP, "image/svg+xml", "blog")).status).toBe(400);
    const tooBig = new Uint8Array(15 * 1024 * 1024 + 1);
    tooBig.set(WEBP);
    expect((await upload(adminTok(h), tooBig, "image/webp", "blog")).status).toBe(413);
    expect(h.store.objects.size).toBe(1);

    // A draft's image previews in the admin through a signed URL.
    const urls: any = await (await h.call("POST", "/api/admin/media-urls", { token: adminTok(h), body: { assetIds: [asset.id] } })).json();
    expect(urls.urls[asset.id]).toMatch(/^\/media\/s\/blog\//);
    expect((await h.call("GET", urls.urls[asset.id])).status).toBe(200);
  });

  it("removes the stored object if the database insert fails", async () => {
    h.repo.failInsertMedia = true;
    expect((await upload(adminTok(h))).status).toBe(500);
    expect(h.store.objects.size).toBe(0);
  });

  it("refuses to delete an image still used by a page", async () => {
    const { asset }: any = await (await upload(adminTok(h))).json();
    h.repo.assetsInUse.add(asset.id);
    expect((await h.call("DELETE", `/api/admin/assets/${asset.id}`, { token: adminTok(h) })).status).toBe(409);
    expect(h.store.objects.has(asset.r2_key)).toBe(true);
    h.repo.assetsInUse.delete(asset.id);
    expect((await h.call("DELETE", `/api/admin/assets/${asset.id}`, { token: adminTok(h) })).status).toBe(200);
    expect(h.store.objects.has(asset.r2_key)).toBe(false);
  });

  it("issues signed preview URLs to admins only", async () => {
    const { asset }: any = await (await upload(adminTok(h))).json();
    const denied = await h.call("POST", "/api/admin/media-urls", { token: tok(USER, "aal2"), body: { assetIds: [asset.id] } });
    expect(denied.status).toBe(403);
    const ok: any = await (await h.call("POST", "/api/admin/media-urls", { token: adminTok(h), body: { assetIds: [asset.id] } })).json();
    expect(ok.urls[asset.id]).toMatch(/^\/media\/s\/page\//);
  });
});

describe("analytics ingest", () => {
  it("accepts known events, strips our own referrer, and validates CTAs", async () => {
    const h = harness();
    const ok = await h.call("POST", "/api/events", {
      body: { event: "cta_click", cta: "amazon", referrer: "https://www.reddit.com/r/AImanga/", utm: { source: "reddit" } },
    });
    expect(ok.status).toBe(202);
    expect(h.repo.analytics[0]).toMatchObject({ event: "cta_click", cta: "amazon", referrer_host: "www.reddit.com", utm_source: "reddit" });
    await h.call("POST", "/api/events", { body: { event: "chapter_open", referrer: "https://euphoria.test/manga" } });
    expect(h.repo.analytics[1]!.referrer_host).toBeNull();
    expect((await h.call("POST", "/api/events", { body: { event: "drop_tables" } })).status).toBe(400);
    expect((await h.call("POST", "/api/events", { body: { event: "cta_click", cta: "evil" } })).status).toBe(400);
  });

  it("rate-limits a single client", async () => {
    const h = harness();
    let last = 0;
    for (let i = 0; i < 65; i++) last = (await h.call("POST", "/api/events", { body: { event: "chapter_open" } })).status;
    expect(last).toBe(429);
  });
});

describe("routing", () => {
  it("returns 404/405 for unknown paths and wrong methods; health exposes no secrets", async () => {
    const h = harness();
    expect((await h.call("GET", "/api/nope")).status).toBe(404);
    expect((await h.call("GET", "/api/billing/checkout")).status).toBe(405);
    const health = await (await h.call("GET", "/api/health")).text();
    expect(health).not.toMatch(/sk_test|whsec|service|media-signing/);
    expect(JSON.parse(health)).toMatchObject({ ok: true, environment: "development", stripe: { configured: true, livemode: false } });
  });
});
