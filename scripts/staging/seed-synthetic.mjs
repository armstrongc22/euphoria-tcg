#!/usr/bin/env node
/**
 * Fills a STAGING Supabase project with synthetic accounts. Never production.
 *
 *   node scripts/staging/seed-synthetic.mjs            dry run: checks the target, prints the plan, sends nothing
 *   node scripts/staging/seed-synthetic.mjs --apply    creates the accounts and their rows (idempotent)
 *   --env-file <path>                                  default apps/edge/.dev.vars (git-ignored)
 *
 * The env file needs SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
 * SUPABASE_PROJECT_REF, PRODUCTION_SUPABASE_PROJECT_REF and, for --apply,
 * STAGING_SEED_PASSWORD (12+ characters; the synthetic accounts' password).
 * STAGING_SEED_EMAIL_DOMAIN is optional (default example.com).
 *
 * Safeguards:
 *   - the same production guard as the Worker (apps/edge/src/target.ts): the
 *     project must be declared and provably not production, or nothing is sent;
 *   - only reserved, undeliverable email domains (RFC 2606: example.com/.net/.org,
 *     .test, .example, .invalid), so no real person's address is ever used;
 *   - TCG rows are written AS each synthetic player, through RLS, exactly like the
 *     game does. The service key is used only to create accounts and one manga
 *     grant, so the seed also works once service_role is read-only on TCG tables;
 *   - nothing secret is printed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkSupabaseTarget, serviceKeyHeaders } from "../../apps/edge/src/target.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RESERVED_DOMAIN = /^(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|[a-z0-9-]+\.(?:test|example|invalid))$|^(?:[a-z0-9-]+\.)*(?:test|example|invalid)$/;

/** Reads KEY=value lines (the .dev.vars format). */
export function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** Two TCG players with a little history, two manga readers, one admin candidate. */
export function plan(domain, cards) {
  const monk = cards.filter((c) => c.faction === "Monk" && c.type === "Warrior");
  const dwarf = cards.filter((c) => c.faction === "Dwarf" && c.type === "Warrior");
  return [
    { email: `player.monk@${domain}`, role: "TCG player", faction: "Monk", opponent: "Dwarf", wins: 5, reward: monk[0] },
    { email: `player.dwarf@${domain}`, role: "TCG player", faction: "Dwarf", opponent: "Monk", wins: 1, reward: null, extra: dwarf[0] },
    { email: `reader.free@${domain}`, role: "manga reader" },
    { email: `reader.granted@${domain}`, role: "manga reader with a complimentary grant", grant: true },
    { email: `admin.candidate@${domain}`, role: "admin candidate (promote by hand, with MFA)" },
  ];
}

export async function seed({ vars, apply = false, fetchImpl = fetch, log = console.log, cards }) {
  const url = (vars.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const anon = (vars.SUPABASE_ANON_KEY ?? "").trim();
  const service = (vars.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const target = checkSupabaseTarget({
    environment: "staging",
    url,
    keys: [anon, service],
    declaredRef: vars.SUPABASE_PROJECT_REF,
    productionRef: vars.PRODUCTION_SUPABASE_PROJECT_REF,
  });
  if (!target.ok) throw new Error(`Refusing to seed: ${target.problem}`);
  if (!anon || !service) throw new Error("Refusing to seed: SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required");
  const domain = (vars.STAGING_SEED_EMAIL_DOMAIN ?? "example.com").trim().toLowerCase();
  if (!RESERVED_DOMAIN.test(domain)) {
    throw new Error(`Refusing to seed: ${domain} is not a reserved test domain (use example.com, or a .test/.example/.invalid name)`);
  }
  const accounts = plan(domain, cards);
  log(`Target: staging project ${target.ref}${target.local ? " (local)" : ""}. Email domain: ${domain}.`);
  for (const a of accounts) log(`  ${a.email}: ${a.role}`);
  if (!apply) {
    log("Dry run: nothing was sent. Add --apply to create these.");
    return { applied: false, accounts: accounts.map((a) => a.email) };
  }
  const password = vars.STAGING_SEED_PASSWORD ?? "";
  if (password.length < 12) throw new Error("Refusing to seed: STAGING_SEED_PASSWORD must be at least 12 characters");

  const call = async (method, p, body, headers) => {
    const res = await fetchImpl(`${url}${p}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status, json };
  };
  const admin = serviceKeyHeaders(service);
  const asUser = (token) => ({ apikey: anon, Authorization: `Bearer ${token}` });
  const must = (r, what) => {
    if (r.status >= 300) throw new Error(`${what} failed (${r.status} ${r.json?.code ?? r.json?.error_code ?? ""} ${r.json?.message ?? r.json?.msg ?? ""})`.trim());
    return r.json;
  };

  let existing = null;
  const findUser = async (email) => {
    if (!existing) {
      existing = new Map();
      for (let page = 1; page < 50; page++) {
        const users = must(await call("GET", `/auth/v1/admin/users?page=${page}&per_page=200`, undefined, admin), "listing accounts")?.users ?? [];
        for (const u of users) existing.set(String(u.email).toLowerCase(), u.id);
        if (users.length < 200) break;
      }
    }
    return existing.get(email) ?? null;
  };

  const summary = [];
  for (const a of accounts) {
    const created = await call("POST", "/auth/v1/admin/users", {
      email: a.email, password, email_confirm: true, user_metadata: { synthetic: true, seed: "euphoria-staging" },
    }, admin);
    let id = created.status < 300 ? created.json?.id : null;
    if (!id) {
      if (created.status !== 422 && created.status !== 409 && created.status !== 400) must(created, `creating ${a.email}`);
      id = await findUser(a.email);
      if (!id) must(created, `creating ${a.email}`);
    }
    let rows = "account only";

    if (a.faction) {
      const session = must(await call("POST", "/auth/v1/token?grant_type=password", { email: a.email, password }, { apikey: anon }), `signing in ${a.email}`);
      const h = asUser(session.access_token);
      const already = must(await call("GET", `/rest/v1/match_history?select=id&user_id=eq.${id}&limit=1`, undefined, h), "reading match history");
      if (already.length > 0) {
        rows = "TCG rows already seeded";
      } else {
        must(await call("POST", "/rest/v1/profiles?on_conflict=id", { id, email: a.email, selected_faction: a.faction },
          { ...h, Prefer: "resolution=merge-duplicates,return=minimal" }), "writing the profile");
        const matches = Array.from({ length: a.wins }, (_, i) => ({
          user_id: id, player_faction: a.faction, opponent_faction: a.opponent, winner: a.faction, result: "win",
          turns: 8 + i, lives_left_player: 2, lives_left_opponent: 0, warriors_summoned_player: 5,
          warriors_summoned_opponent: 4, direct_attacks_player: 3, direct_attacks_opponent: 1,
        }));
        matches.push({ ...matches[0], winner: a.opponent, result: "loss", lives_left_player: 0, lives_left_opponent: 1 });
        must(await call("POST", "/rest/v1/match_history", matches, { ...h, Prefer: "return=minimal" }), "writing matches");
        const card = a.reward ?? a.extra;
        if (card) {
          must(await call("POST", "/rest/v1/owned_cards", {
            user_id: id, card_slug: card.slug, card_name: card.name, faction: card.faction, card_type: card.type,
          }, { ...h, Prefer: "return=minimal" }), "writing an owned card");
        }
        if (a.reward) {
          must(await call("POST", "/rest/v1/reward_events", {
            user_id: id, player_faction: a.faction, chosen_slug: a.reward.slug, option_slugs: [a.reward.slug], milestone: 5, tier: 1,
          }, { ...h, Prefer: "return=minimal" }), "writing a reward event");
        }
        rows = `profile, ${matches.length} matches${card ? ", 1 card" : ""}${a.reward ? ", 1 reward event" : ""}`;
      }
    }

    if (a.grant) {
      const g = await call("POST", "/rest/v1/access_grants", {
        user_id: id, kind: "complimentary", reason: "synthetic staging seed", reference: `staging-seed-${a.email}`,
      }, { ...admin, Prefer: "return=minimal" });
      if (g.status === 409) rows = "complimentary grant already present";
      else { must(g, "writing the grant"); rows = "complimentary grant"; }
    }
    summary.push({ email: a.email, rows });
    log(`  ${a.email}: ${rows}`);
  }
  log("Done. Admin access is never seeded: add the admin candidate to app_admins by hand after enrolling MFA (docs/staging.md).");
  return { applied: true, accounts: summary };
}

async function main(argv) {
  const apply = argv.includes("--apply");
  const i = argv.indexOf("--env-file");
  const file = i >= 0 ? path.resolve(argv[i + 1] ?? "") : path.join(ROOT, "apps/edge/.dev.vars");
  let text;
  try { text = readFileSync(file, "utf8"); } catch {
    throw new Error(`Refusing to seed: ${path.relative(ROOT, file)} not found (see docs/staging.md)`);
  }
  const cards = JSON.parse(readFileSync(path.join(ROOT, "data/cards/cards.json"), "utf8"));
  await seed({ vars: parseEnvFile(text), apply, cards: Array.isArray(cards) ? cards : cards.cards });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(2); });
}
