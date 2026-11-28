/** scripts/staging/seed-synthetic.mjs: synthetic data only, staging only, nothing secret printed. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs script without type declarations
import { parseEnvFile, seed } from "../../../scripts/staging/seed-synthetic.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CARDS = JSON.parse(readFileSync(path.join(ROOT, "data/cards/cards.json"), "utf8"));
const STAGING = "stagingref0000000000";
const PROD = "prodref0000000000000";
const SERVICE = "sb_secret_service-key-value";
const PASSWORD = "synthetic-password-123";
const VARS = {
  SUPABASE_URL: `https://${STAGING}.supabase.co`,
  SUPABASE_ANON_KEY: "sb_publishable_anon",
  SUPABASE_SERVICE_ROLE_KEY: SERVICE,
  SUPABASE_PROJECT_REF: STAGING,
  PRODUCTION_SUPABASE_PROJECT_REF: PROD,
  STAGING_SEED_PASSWORD: PASSWORD,
};

/** A tiny Auth + PostgREST stand-in that records every request. */
function fakeSupabase() {
  const users = new Map<string, string>();
  const rows: Record<string, Array<Record<string, unknown>>> = {};
  const calls: Array<{ method: string; path: string; headers: Record<string, string>; body: unknown }> = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (input: string, init: RequestInit) => {
    const u = new URL(input);
    const p = u.pathname + u.search;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const headers = init.headers as Record<string, string>;
    calls.push({ method: init.method!, path: p, headers, body });
    if (p === "/auth/v1/admin/users" && init.method === "POST") {
      if (users.has(body.email)) return json(422, { code: "email_exists", msg: "exists" });
      const id = `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, "0")}`;
      users.set(body.email, id);
      return json(200, { id, email: body.email });
    }
    if (u.pathname === "/auth/v1/admin/users") return json(200, { users: [...users].map(([email, id]) => ({ email, id })) });
    if (u.pathname === "/auth/v1/token") return json(200, { access_token: `user-token-${users.get(body.email)}` });
    const table = u.pathname.replace("/rest/v1/", "");
    if (init.method === "GET") {
      const id = u.searchParams.get("user_id")?.replace("eq.", "");
      return json(200, (rows[table] ?? []).filter((r) => r.user_id === id));
    }
    const list = Array.isArray(body) ? body : [body];
    if (table === "access_grants" && (rows[table] ?? []).some((r) => r.reference === body.reference)) return json(409, { code: "23505" });
    (rows[table] ??= []).push(...list);
    return new Response("", { status: 201 });
  };
  return { users, rows, calls, fetchImpl };
}

const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (l: string) => lines.push(l) };
};

describe("seed-synthetic", () => {
  it("refuses the production project and undeclared projects before sending anything", async () => {
    const sb = fakeSupabase();
    const prod = { ...VARS, SUPABASE_URL: `https://${PROD}.supabase.co`, SUPABASE_PROJECT_REF: PROD };
    await expect(seed({ vars: prod, apply: true, fetchImpl: sb.fetchImpl, log: () => {}, cards: CARDS }))
      .rejects.toThrow("Refusing to seed: staging must never use the production Supabase project");
    await expect(seed({ vars: { ...VARS, PRODUCTION_SUPABASE_PROJECT_REF: "" }, apply: true, fetchImpl: sb.fetchImpl, log: () => {}, cards: CARDS }))
      .rejects.toThrow(/PRODUCTION_SUPABASE_PROJECT_REF/);
    expect(sb.calls).toEqual([]);
  });

  it("uses reserved test domains only", async () => {
    for (const domain of ["example.com", "staging.example.org", "euphoria.test", "x.invalid"]) {
      await expect(seed({ vars: { ...VARS, STAGING_SEED_EMAIL_DOMAIN: domain }, cards: CARDS, log: () => {} })).resolves.toBeTruthy();
    }
    for (const domain of ["gmail.com", "euphoriauniverse.com", "example.com.evil.io", "test.com"]) {
      await expect(seed({ vars: { ...VARS, STAGING_SEED_EMAIL_DOMAIN: domain }, cards: CARDS, log: () => {} }), domain)
        .rejects.toThrow(/not a reserved test domain/);
    }
  });

  it("dry-runs by default", async () => {
    const sb = fakeSupabase();
    const out = quiet();
    const r = await seed({ vars: VARS, fetchImpl: sb.fetchImpl, log: out.log, cards: CARDS });
    expect(r.applied).toBe(false);
    expect(sb.calls).toEqual([]);
    expect(out.lines.at(-1)).toMatch(/Dry run: nothing was sent/);
  });

  it("creates synthetic accounts, writes TCG rows as each player, and is idempotent", async () => {
    const sb = fakeSupabase();
    const out = quiet();
    await seed({ vars: VARS, apply: true, fetchImpl: sb.fetchImpl, log: out.log, cards: CARDS });
    expect([...sb.users.keys()]).toEqual([
      "player.monk@example.com", "player.dwarf@example.com", "reader.free@example.com",
      "reader.granted@example.com", "admin.candidate@example.com",
    ]);
    // TCG rows go through RLS with each player's own session, never the service key.
    const tcg = sb.calls.filter((c) => /^\/rest\/v1\/(profiles|match_history|owned_cards|reward_events)/.test(c.path));
    expect(tcg.length).toBeGreaterThan(0);
    for (const c of tcg) expect(c.headers.Authorization).toMatch(/^Bearer user-token-/);
    for (const c of sb.calls.filter((c) => c.headers.apikey === SERVICE)) {
      expect(c.path).toMatch(/^\/(auth\/v1\/admin\/users|rest\/v1\/access_grants)/);
      expect(c.headers).not.toHaveProperty("Authorization"); // sb_secret_ keys go in apikey only
    }
    expect(sb.rows.match_history!.length).toBe(6 + 2);
    expect(sb.rows.owned_cards!.map((r) => r.faction)).toEqual(["Monk", "Dwarf"]);
    expect(sb.rows.access_grants).toHaveLength(1);
    const counts = Object.fromEntries(Object.entries(sb.rows).map(([t, r]) => [t, r.length]));

    await seed({ vars: VARS, apply: true, fetchImpl: sb.fetchImpl, log: out.log, cards: CARDS });
    expect(sb.users.size).toBe(5);
    expect(Object.fromEntries(Object.entries(sb.rows).map(([t, r]) => [t, r.length]))).toEqual(counts);
    expect(out.lines.join("\n")).toMatch(/TCG rows already seeded/);
    expect(out.lines.join("\n")).toMatch(/complimentary grant already present/);

    const printed = out.lines.join("\n");
    expect(printed).not.toContain(SERVICE);
    expect(printed).not.toContain(PASSWORD);
  });

  it("needs a real password to apply", async () => {
    await expect(seed({ vars: { ...VARS, STAGING_SEED_PASSWORD: "short" }, apply: true, fetchImpl: fakeSupabase().fetchImpl, log: () => {}, cards: CARDS }))
      .rejects.toThrow(/at least 12 characters/);
  });

  it("parses .dev.vars files", () => {
    expect(parseEnvFile("# c\nA=1\nB = \"two\"\n  # C=3\nD=\n")).toEqual({ A: "1", B: "two", D: "" });
  });
});
