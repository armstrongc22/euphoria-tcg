/**
 * The production guard (src/target.ts) and the Worker's database scope
 * (src/db.ts): development and staging can't reach the production Supabase
 * project, and the service key can't reach a TCG table.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { describeConfig, loadConfig } from "../src/config";
import { DbError, PostgrestClient, WORKER_RPCS, WORKER_TABLES, assertWorkerScope } from "../src/db";
import { checkSupabaseTarget, legacyKeyClaims, supabaseRefFromUrl } from "../src/target";
import { TEST_ENV } from "./fakes";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

/** A legacy-style Supabase key (unsigned: the guard only reads the claims). */
const jwt = (claims: Record<string, unknown>) =>
  `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const STAGING = "stagingref0000000000";
const PROD = "prodref0000000000000";
const staging = { environment: "staging" as const, url: `https://${STAGING}.supabase.co`, declaredRef: STAGING, productionRef: PROD };

describe("checkSupabaseTarget", () => {
  it("accepts a declared staging project that is not production", () => {
    expect(checkSupabaseTarget(staging)).toEqual({ ok: true, ref: STAGING, local: false });
    expect(checkSupabaseTarget({ ...staging, environment: "development" }).ok).toBe(true);
  });

  it("refuses the production project outside production", () => {
    for (const environment of ["development", "staging"] as const) {
      const r = checkSupabaseTarget({ environment, url: `https://${PROD}.supabase.co`, declaredRef: PROD, productionRef: PROD });
      expect(r).toEqual({ ok: false, problem: `${environment} must never use the production Supabase project` });
    }
  });

  it("fails closed when a ref is missing or does not match the URL", () => {
    expect(checkSupabaseTarget({ ...staging, declaredRef: undefined }).ok).toBe(false);
    expect(checkSupabaseTarget({ ...staging, declaredRef: "  " }).ok).toBe(false);
    expect(checkSupabaseTarget({ ...staging, productionRef: null }).ok).toBe(false);
    expect(checkSupabaseTarget({ ...staging, declaredRef: "otherref" }).ok).toBe(false);
    // A declared "staging" ref is not enough if it is really production.
    expect(checkSupabaseTarget({ ...staging, url: `https://${PROD}.supabase.co`, declaredRef: PROD }).ok).toBe(false);
  });

  it("refuses unknown hosts, and a local stack in production", () => {
    for (const url of ["https://db.example.com", "http://stagingref.supabase.co", "https://a.supabase.co.evil.com", "postgres://x"]) {
      expect(checkSupabaseTarget({ ...staging, url }).ok, url).toBe(false);
    }
    expect(checkSupabaseTarget({ environment: "development", url: "http://127.0.0.1:54321" })).toEqual({ ok: true, ref: "local", local: true });
    expect(checkSupabaseTarget({ environment: "production", url: "http://127.0.0.1:54321" }).ok).toBe(false);
  });

  it("refuses a legacy key from another project", () => {
    expect(checkSupabaseTarget({ ...staging, keys: [jwt({ ref: STAGING, role: "service_role" })] }).ok).toBe(true);
    expect(checkSupabaseTarget({ ...staging, keys: [jwt({ ref: PROD, role: "service_role" })] })).toEqual({
      ok: false, problem: "a Supabase key belongs to a different project than SUPABASE_URL",
    });
    expect(checkSupabaseTarget({ ...staging, keys: ["sb_secret_opaque", null, undefined] }).ok).toBe(true);
  });

  it("binds production to its declared project too", () => {
    const prod = { environment: "production" as const, url: `https://${PROD}.supabase.co`, declaredRef: PROD, productionRef: PROD };
    expect(checkSupabaseTarget(prod).ok).toBe(true);
    expect(checkSupabaseTarget({ ...prod, productionRef: undefined }).ok).toBe(true);
    expect(checkSupabaseTarget({ ...prod, declaredRef: undefined }).ok).toBe(false);
    expect(checkSupabaseTarget({ ...prod, url: `https://${STAGING}.supabase.co`, declaredRef: STAGING }).ok).toBe(false);
  });

  it("parses refs and legacy claims", () => {
    expect(supabaseRefFromUrl(`https://${STAGING}.supabase.co/`)).toBe(STAGING);
    expect(supabaseRefFromUrl("http://localhost:54321")).toBe("local");
    expect(supabaseRefFromUrl("https://example.com")).toBeNull();
    expect(legacyKeyClaims(jwt({ ref: "r", role: "anon" }))).toEqual({ ref: "r", role: "anon" });
    expect(legacyKeyClaims("sb_publishable_x")).toBeNull();
    expect(legacyKeyClaims("eyJ.not-base64-json.x")).toBeNull();
  });

  it("is importable by plain Node scripts", () => {
    const url = pathToFileURL(path.join(ROOT, "apps/edge/src/target.ts")).href;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e",
      `const m = await import(${JSON.stringify(url)}); console.log(JSON.stringify(m.checkSupabaseTarget(${JSON.stringify({ ...staging, url: `https://${PROD}.supabase.co`, declaredRef: PROD })})));`,
    ], { encoding: "utf8" });
    expect(JSON.parse(out.trim()).ok).toBe(false);
  });
});

describe("loadConfig: the Worker refuses a Supabase project it can't vouch for", () => {
  it("keeps the test project", () => {
    expect(loadConfig(TEST_ENV).supabase).not.toBeNull();
    expect(loadConfig(TEST_ENV).supabaseProblem).toBeNull();
  });

  it("switches Supabase off (503 not_configured) instead of reaching production", () => {
    const cfg = loadConfig({ ...TEST_ENV, ENVIRONMENT: "staging", SUPABASE_URL: "https://prodref.supabase.co", SUPABASE_PROJECT_REF: "prodref" });
    expect(cfg.supabase).toBeNull();
    expect(cfg.supabaseProblem).toBe("staging must never use the production Supabase project");
    const health = describeConfig(cfg, false);
    expect(health).toMatchObject({ supabase: false, supabaseProblem: cfg.supabaseProblem });
    expect(JSON.stringify(health)).not.toContain("service");
  });

  it("fails closed without the refs", () => {
    const { SUPABASE_PROJECT_REF: _a, PRODUCTION_SUPABASE_PROJECT_REF: _b, ...noRefs } = TEST_ENV;
    expect(loadConfig(noRefs).supabase).toBeNull();
    expect(loadConfig({ ...noRefs, SUPABASE_PROJECT_REF: "proj" }).supabaseProblem).toMatch(/PRODUCTION_SUPABASE_PROJECT_REF/);
    // A missing or mistyped ENVIRONMENT is production: it must name its own project.
    expect(loadConfig({ ...TEST_ENV, ENVIRONMENT: undefined, PRODUCTION_SUPABASE_PROJECT_REF: undefined }).supabase).not.toBeNull();
    expect(loadConfig({ ...noRefs, ENVIRONMENT: undefined }).supabase).toBeNull();
  });

  it("refuses keys in the wrong slot or from another project", () => {
    const bad = [
      { SUPABASE_ANON_KEY: "sb_secret_abc" },
      { SUPABASE_ANON_KEY: jwt({ ref: "proj", role: "service_role" }) },
      { SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_abc" },
      { SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "proj", role: "anon" }) },
      { SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "prodref", role: "service_role" }) },
    ];
    for (const over of bad) expect(loadConfig({ ...TEST_ENV, ...over }).supabase, JSON.stringify(over)).toBeNull();
    expect(loadConfig({ ...TEST_ENV, SUPABASE_ANON_KEY: "sb_publishable_abc", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abc" }).supabase).not.toBeNull();
  });

  it("the wrangler and .dev.vars templates declare both refs for every environment", () => {
    const wrangler = read("apps/edge/wrangler.jsonc");
    expect(wrangler.match(/"SUPABASE_PROJECT_REF"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(wrangler.match(/"PRODUCTION_SUPABASE_PROJECT_REF"/g)?.length).toBeGreaterThanOrEqual(2);
    const example = read("apps/edge/.dev.vars.example");
    expect(example).toMatch(/^SUPABASE_PROJECT_REF=/m);
    expect(example).toMatch(/^PRODUCTION_SUPABASE_PROJECT_REF=/m);
  });
});

describe("the Worker's database scope", () => {
  const MANGA = read("supabase/migrations/20261126170000_manga_platform.sql");
  // The admin unlock adds the step functions the Worker calls (and redefines is_admin).
  const PLATFORM = MANGA + read("supabase/migrations/20261205130000_admin_unlock.sql");
  const TCG = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks",
    "feedback_reports", "pvp_rooms", "pvp_matches", "interest_signups"];

  it("allows exactly the manga tables and functions db.ts uses", () => {
    const src = read("apps/edge/src/db.ts");
    const calls = [...src.matchAll(/this\.pg\.(request|rpc)(?:<[^(]*>)?\(\s*(?:"(?:GET|POST|PATCH|DELETE)",\s*)?[`"]([a-z_0-9]+)/g)];
    const used = (kind: string) => [...new Set(calls.filter((m) => m[1] === kind).map((m) => m[2]!))].sort();
    expect(used("request")).toEqual([...WORKER_TABLES].sort());
    expect(used("rpc")).toEqual([...WORKER_RPCS].sort());
  });

  it("names only objects the manga platform migrations create, never a TCG or site table", () => {
    for (const t of WORKER_TABLES) {
      expect(MANGA, t).toMatch(new RegExp(`create table if not exists public\\.${t} \\(`));
      expect(TCG).not.toContain(t);
    }
    for (const f of WORKER_RPCS) expect(PLATFORM, f).toMatch(new RegExp(`create or replace function public\\.${f}\\(`));
  });

  it("refuses anything else before any request is sent", async () => {
    let sent = 0;
    const pg = new PostgrestClient(
      { url: "https://proj.supabase.co", anonKey: "anon", serviceRoleKey: "service", jwtSecret: null },
      async () => { sent++; return new Response("[]"); },
    );
    const outside = [
      ...TCG.map((t) => `${t}?select=*`),
      "owned_cards", "rpc/join_pvp_room", "rpc/admin_grant_access", "subscriptions/../profiles",
      "SUBSCRIPTIONS", "", "rpc/", "app_admins?select=*", "access_grants",
    ];
    for (const p of outside) {
      await expect(pg.request("POST", p, {}), p).rejects.toMatchObject({ status: 403, code: "worker_scope" });
    }
    expect(sent).toBe(0);
    await expect(pg.request("GET", "subscriptions?select=*")).resolves.toEqual([]);
    expect(sent).toBe(1);
    expect(() => assertWorkerScope("rpc/has_premium_access")).not.toThrow();
    expect(() => assertWorkerScope("profiles")).toThrow(DbError);
  });

  it("sends a new secret key in apikey only, a legacy key in both headers", async () => {
    const seen: Array<Record<string, string>> = [];
    const capture = async (_: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init!.headers as Record<string, string>);
      return new Response("[]");
    };
    const cfg = { url: "https://proj.supabase.co", anonKey: "sb_publishable_a", jwtSecret: null };
    await new PostgrestClient({ ...cfg, serviceRoleKey: "sb_secret_s" }, capture).request("GET", "subscriptions");
    await new PostgrestClient({ ...cfg, serviceRoleKey: "eyJlegacy" }, capture).request("GET", "subscriptions");
    await new PostgrestClient({ ...cfg, serviceRoleKey: "sb_secret_s" }, capture).rpc("is_admin", {}, { userJwt: "user.jwt" });
    expect(seen[0]).toMatchObject({ apikey: "sb_secret_s" });
    expect(seen[0]).not.toHaveProperty("Authorization");
    expect(seen[1]).toMatchObject({ apikey: "eyJlegacy", Authorization: "Bearer eyJlegacy" });
    expect(seen[2]).toMatchObject({ apikey: "sb_publishable_a", Authorization: "Bearer user.jwt" });
  });
});
