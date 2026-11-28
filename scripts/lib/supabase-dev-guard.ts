/**
 * Vite plugin for apps/site and apps/web: the local dev server must not talk to
 * the production Supabase project by accident, and no build may bundle a secret.
 *
 * - `vite` (dev server): a hosted VITE_SUPABASE_URL is accepted only when it is
 *   SUPABASE_PROJECT_REF and differs from PRODUCTION_SUPABASE_PROJECT_REF (set
 *   both in the app's .env.local; they are refs, not secrets, and have no VITE_
 *   prefix, so they never reach the bundle). No URL = the localStorage demo
 *   backend, which touches no project. To use production deliberately for one
 *   session, set EUPHORIA_ALLOW_PRODUCTION_DEV=1 in the shell (never in a file).
 * - Every command: a secret key in VITE_SUPABASE_ANON_KEY would be shipped to
 *   every browser, so it stops the build.
 *
 * `vite build` and `vite preview` are otherwise unchanged: production builds
 * (deploy-cloudflare.yml) don't declare refs and don't need them.
 */
import { loadEnv, type Plugin } from "vite";
import { checkSupabaseTarget, legacyKeyClaims } from "../../apps/edge/src/target";

type EnvMap = Record<string, string | undefined>;

export function bundledSecretProblem(env: EnvMap): string | null {
  const key = env["VITE_SUPABASE_ANON_KEY"]?.trim() ?? "";
  if (/^sb_secret_/.test(key) || legacyKeyClaims(key)?.role === "service_role") {
    return "VITE_SUPABASE_ANON_KEY holds a secret key, which would be published in the bundle. Use the anon or publishable key.";
  }
  return null;
}

export function devSupabaseProblem(fileEnv: EnvMap, shellEnv: EnvMap = {}): string | null {
  const url = fileEnv["VITE_SUPABASE_URL"]?.trim();
  if (!url) return null;
  if (shellEnv["EUPHORIA_ALLOW_PRODUCTION_DEV"] === "1") return null;
  const r = checkSupabaseTarget({
    environment: "development",
    url,
    keys: [fileEnv["VITE_SUPABASE_ANON_KEY"]],
    declaredRef: fileEnv["SUPABASE_PROJECT_REF"],
    productionRef: fileEnv["PRODUCTION_SUPABASE_PROJECT_REF"],
  });
  if (r.ok) return null;
  return `Refusing to start the dev server: ${r.problem}. Point VITE_SUPABASE_URL at the staging project and set ` +
    "SUPABASE_PROJECT_REF and PRODUCTION_SUPABASE_PROJECT_REF in .env.local (docs/staging.md). To use production " +
    "on purpose for this one session, run with EUPHORIA_ALLOW_PRODUCTION_DEV=1 set in the shell.";
}

export function supabaseDevGuard(): Plugin {
  return {
    name: "euphoria-supabase-dev-guard",
    config(config, { command, mode, isPreview }) {
      const dir = config.envDir || config.root || process.cwd();
      const fileEnv: EnvMap = { ...loadEnv(mode, dir, ""), ...pick(process.env) };
      const problem = bundledSecretProblem(fileEnv) ??
        (command === "serve" && !isPreview ? devSupabaseProblem(fileEnv, process.env) : null);
      if (problem) throw new Error(problem);
    },
  };
}

/** Shell values Vite would also inline (it lets process.env override .env files). */
function pick(env: NodeJS.ProcessEnv): EnvMap {
  const names = ["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY", "SUPABASE_PROJECT_REF", "PRODUCTION_SUPABASE_PROJECT_REF"];
  return Object.fromEntries(names.filter((n) => env[n] !== undefined).map((n) => [n, env[n]]));
}
