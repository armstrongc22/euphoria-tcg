/**
 * The manga platform's API client sends the reader's session to every Worker
 * route that needs one. The page tests mock `api` wholesale, so this is where a
 * missing Authorization header shows up: email confirmation once went out with
 * `auth: false`, and the Worker, which binds verification to the signed-in
 * account, refused every real link with "Sign in required" (found in the
 * staging browser run, 2026-11-29).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  session: { access_token: "reader-access-token" } as null | { access_token: string },
}));

vi.mock("@euphoria/core/supabase-client", () => ({
  getSupabaseClient: () => ({
    auth: { getSession: () => Promise.resolve({ data: { session: fake.session }, error: null }) },
  }),
}));

import { api } from "../src/platform/api";

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };
let sent: Sent[] = [];

beforeEach(() => {
  sent = [];
  fake.session = { access_token: "reader-access-token" };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    sent.push({
      url,
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform API client", () => {
  it("confirms an email with the signed-in reader's session (the Worker binds the token to that account)", async () => {
    await api.confirmVerification("tok_abcdefghijklmnopqrstuvwxyz");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: "/api/account/verification/confirm",
      method: "POST",
      body: { token: "tok_abcdefghijklmnopqrstuvwxyz" },
    });
    expect(sent[0]!.headers.Authorization).toBe("Bearer reader-access-token");
  });

  it("sends the session for the other account routes too", async () => {
    await api.me();
    await api.sendVerification();
    await api.checkout("monthly");
    await api.portal();
    await api.syncBilling();
    expect(sent.map((r) => r.url)).toEqual([
      "/api/me", "/api/account/verification", "/api/billing/checkout", "/api/billing/portal", "/api/billing/sync",
    ]);
    for (const r of sent) expect(r.headers.Authorization, r.url).toBe("Bearer reader-access-token");
  });

  it("sends no Authorization header when nobody is signed in", async () => {
    fake.session = null;
    await api.confirmVerification("tok_abcdefghijklmnopqrstuvwxyz");
    expect(sent[0]!.headers.Authorization).toBeUndefined();
  });
});
