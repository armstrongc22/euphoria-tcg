// @vitest-environment node
/** The site and TCG dev servers refuse the production Supabase project (scripts/lib/supabase-dev-guard.ts). */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConfigEnv, UserConfig } from "vite";
import { bundledSecretProblem, devSupabaseProblem, supabaseDevGuard } from "../../../scripts/lib/supabase-dev-guard";

const STAGING = "stagingref0000000000";
const PROD = "prodref0000000000000";
const jwt = (claims: Record<string, unknown>) =>
  `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const declared = { SUPABASE_PROJECT_REF: STAGING, PRODUCTION_SUPABASE_PROJECT_REF: PROD };

describe("devSupabaseProblem", () => {
  it("allows the demo backend (no URL), a local stack and a declared staging project", () => {
    expect(devSupabaseProblem({})).toBeNull();
    expect(devSupabaseProblem({ VITE_SUPABASE_URL: "http://127.0.0.1:54321" })).toBeNull();
    expect(devSupabaseProblem({ VITE_SUPABASE_URL: `https://${STAGING}.supabase.co`, ...declared })).toBeNull();
  });

  it("refuses production, and an undeclared hosted project", () => {
    expect(devSupabaseProblem({ VITE_SUPABASE_URL: `https://${PROD}.supabase.co`, ...declared, SUPABASE_PROJECT_REF: PROD }))
      .toMatch(/^Refusing to start the dev server: development must never use the production Supabase project/);
    expect(devSupabaseProblem({ VITE_SUPABASE_URL: `https://${PROD}.supabase.co` })).toMatch(/SUPABASE_PROJECT_REF/);
  });

  it("takes the production override from the shell only", () => {
    const fileEnv = { VITE_SUPABASE_URL: `https://${PROD}.supabase.co`, EUPHORIA_ALLOW_PRODUCTION_DEV: "1" };
    expect(devSupabaseProblem(fileEnv)).not.toBeNull();
    expect(devSupabaseProblem(fileEnv, { EUPHORIA_ALLOW_PRODUCTION_DEV: "1" })).toBeNull();
  });
});

describe("bundledSecretProblem", () => {
  it("stops a secret key from being bundled", () => {
    expect(bundledSecretProblem({ VITE_SUPABASE_ANON_KEY: "sb_secret_x" })).not.toBeNull();
    expect(bundledSecretProblem({ VITE_SUPABASE_ANON_KEY: jwt({ role: "service_role", ref: PROD }) })).not.toBeNull();
    expect(bundledSecretProblem({ VITE_SUPABASE_ANON_KEY: jwt({ role: "anon", ref: PROD }) })).toBeNull();
    expect(bundledSecretProblem({ VITE_SUPABASE_ANON_KEY: "sb_publishable_x" })).toBeNull();
  });
});

describe("supabaseDevGuard plugin", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  const run = (env: ConfigEnv) => {
    const hook = supabaseDevGuard().config as (c: UserConfig, e: ConfigEnv) => void;
    return () => hook({ root: dir }, env);
  };

  it("reads .env.local: blocks `vite` on production, leaves build and preview alone", () => {
    dir = mkdtempSync(path.join(tmpdir(), "guard-"));
    writeFileSync(path.join(dir, ".env.local"), `VITE_SUPABASE_URL=https://${PROD}.supabase.co\nVITE_SUPABASE_ANON_KEY=anon\n`);
    expect(run({ command: "serve", mode: "development" })).toThrow(/Refusing to start the dev server/);
    expect(run({ command: "build", mode: "production" })).not.toThrow();
    expect(run({ command: "serve", mode: "production", isPreview: true })).not.toThrow();
  });

  it("stops any command when a secret key would be bundled", () => {
    dir = mkdtempSync(path.join(tmpdir(), "guard-"));
    writeFileSync(path.join(dir, ".env.production"), "VITE_SUPABASE_ANON_KEY=sb_secret_oops\n");
    expect(run({ command: "build", mode: "production" })).toThrow(/secret key/);
  });
});
