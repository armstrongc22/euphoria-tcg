// Staging and production stay apart: local config, keys, guards, CI and the staging database. Never contacts
// production and never prints a key; production's ref is read from .dev.vars, where it is declared only so the
// guards can refuse it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { checkSupabaseTarget } from "../../apps/edge/src/target.ts";
import { ANON, REPO, SB, SERVICE, assertSyntheticProject, check, rest, summary, vars } from "./lib/env.mjs";

const REF = vars.SUPABASE_PROJECT_REF;
const PROD = vars.PRODUCTION_SUPABASE_PROJECT_REF;
const read = (p) => (existsSync(path.join(REPO, p)) ? readFileSync(path.join(REPO, p), "utf8") : null);
const envFile = (text) => Object.fromEntries((text ?? "").split(/\r?\n/).map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, "$2")]));

// ── Local configuration ───────────────────────────────────────────────────────
check("apps/edge/.dev.vars: the declared project is not production, and SUPABASE_URL is that project", REF !== PROD && SB === `https://${REF}.supabase.co`);
const prodNamedBy = Object.entries(vars).filter(([k, v]) => k !== "PRODUCTION_SUPABASE_PROJECT_REF" && v.includes(PROD)).map(([k]) => k);
check("apps/edge/.dev.vars: production's ref appears only as PRODUCTION_SUPABASE_PROJECT_REF", prodNamedBy.length === 0, prodNamedBy.join(", "));
const site = envFile(read("apps/site/.env.local"));
check("apps/site/.env.local: the site talks to the staging project; production's ref appears only as its guard's PRODUCTION_SUPABASE_PROJECT_REF",
  site.VITE_SUPABASE_URL?.replace(/\/+$/, "") === SB && site.SUPABASE_PROJECT_REF === REF
  && !Object.entries(site).some(([k, v]) => k !== "PRODUCTION_SUPABASE_PROJECT_REF" && v.includes(PROD)));
check("the site's public key is the staging anon key the Worker uses", !site.VITE_SUPABASE_ANON_KEY || site.VITE_SUPABASE_ANON_KEY === vars.SUPABASE_ANON_KEY);
const mcp = read(".mcp.json");
check(".mcp.json (local, untracked): the Supabase MCP is scoped to staging, never production",
  mcp === null || (mcp.includes(`project_ref=${REF}`) && !mcp.includes(PROD)));
check("no Supabase CLI link in this clone (supabase/.temp), so no local `supabase db push` can reach a project", !existsSync(path.join(REPO, "supabase/.temp")));
const wr = read("apps/edge/wrangler.jsonc") ?? "";
check("wrangler.jsonc names no project: both refs come from .dev.vars locally and from secrets in production",
  /"SUPABASE_PROJECT_REF":\s*""/.test(wr) && /"PRODUCTION_SUPABASE_PROJECT_REF":\s*""/.test(wr) && !wr.includes(REF) && !wr.includes(PROD));

// ── The keys belong to staging ────────────────────────────────────────────────
const anonOk = (await fetch(`${SB}/auth/v1/settings`, { headers: ANON })).status;
const svcOk = (await rest("app_admins?select=user_id&limit=1", { headers: SERVICE })).status;
check("the anon and server keys in .dev.vars are staging's own (the staging API accepts both)", anonOk === 200 && svcOk === 200, `anon ${anonOk}, server ${svcOk}`);

// ── The Worker's own guard (pure function: no network) ────────────────────────
const keys = [vars.SUPABASE_ANON_KEY, vars.SUPABASE_SERVICE_ROLE_KEY];
const asStaging = checkSupabaseTarget({ environment: "staging", url: SB, keys, declaredRef: REF, productionRef: PROD });
const prodAsStaging = checkSupabaseTarget({ environment: "staging", url: `https://${PROD}.supabase.co`, keys: [], declaredRef: PROD, productionRef: PROD });
const mismatched = checkSupabaseTarget({ environment: "staging", url: `https://${PROD}.supabase.co`, keys: [], declaredRef: REF, productionRef: PROD });
check("Worker guard (apps/edge/src/target.ts): accepts this staging setup", asStaging.ok === true, asStaging.ok ? "" : asStaging.problem);
check("Worker guard: refuses production declared as staging, and a URL that isn't the declared project", !prodAsStaging.ok && !mismatched.ok);

// ── Repository and CI ─────────────────────────────────────────────────────────
const wf = readdirSync(path.join(REPO, ".github/workflows")).map((f) => [f, read(`.github/workflows/${f}`)]);
check("CI workflows name neither project: the targets come from GitHub secrets and variables (production)",
  wf.every(([, t]) => !t.includes(REF) && !t.includes(PROD)), wf.filter(([, t]) => t.includes(REF) || t.includes(PROD)).map(([f]) => f).join(", "));
const mig = read(".github/workflows/supabase-migrations.yml") ?? "";
check("the production migration workflow pushes supabase/migrations only (staging/ and proposed/ never run in CI)",
  /supabase db push/.test(mig) && !/supabase\/(staging|proposed)/.test(mig));
const migrations = readdirSync(path.join(REPO, "supabase/migrations"));
const staged = migrations.filter((f) => /Approved for staging only|staging-only/i.test(read(`supabase/migrations/${f}`)));
const prepared = readdirSync(path.join(REPO, "supabase/proposed/production")).filter((f) => migrations.some((m) => m.endsWith(`_${f}`)));
check("no staging-only SQL and none of the prepared production fixes is in supabase/migrations yet", staged.length === 0 && prepared.length === 0, [...staged, ...prepared].join(", "));
// Staging SQL: everything in supabase/staging, and the proposed files approved for staging only.
const stagingSql = readdirSync(path.join(REPO, "supabase/staging")).filter((f) => f.endsWith(".sql")).map((f) => `supabase/staging/${f}`)
  .concat(readdirSync(path.join(REPO, "supabase/proposed")).filter((f) => f.endsWith(".sql")).map((f) => `supabase/proposed/${f}`)
    .filter((f) => /staging only/i.test(read(f))));
const unguarded = stagingSql.filter((f) => !/reserved test domain|already has accounts/i.test(read(f)));
check(`every staging SQL file (${stagingSql.length}) refuses a project with real accounts`, unguarded.length === 0, unguarded.join(", "));

// ── The staging database ──────────────────────────────────────────────────────
let synthetic = true;
try { await assertSyntheticProject(); } catch { synthetic = false; }
check("staging holds synthetic accounts only (reserved test domains): no production data", synthetic);
const live = (await rest("subscriptions?livemode=is.true&select=stripe_subscription_id&limit=1")).json ?? [];
const liveEv = (await rest("stripe_events?livemode=is.true&select=event_id&limit=1")).json ?? [];
check("staging holds no live-mode Stripe data (subscriptions, webhook events)", live.length === 0 && liveEv.length === 0);
summary();
