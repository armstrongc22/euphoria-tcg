#!/usr/bin/env node
/**
 * Tools for the output of supabase/verify/schema_capture.sql (definitions only,
 * never row data). Nothing here connects to anything: it reads and writes local
 * files.
 *
 *   node scripts/staging/capture.mjs baseline <production capture.csv> [--preflight <preflight.csv>]
 *       Records production's TCG and site structure in
 *       supabase/staging/production-structure.json. It then regenerates
 *       supabase/staging/tcg_baseline.sql from it: the hand-made tables exactly
 *       as production has them.
 *
 *   node scripts/staging/capture.mjs compare <expected> <actual> [--all]
 *       Compares two captures, each a capture CSV or production-structure.json:
 *       production against staging, or production against a restored backup. By
 *       default it compares the TCG and site tables and their functions. --all
 *       compares every row except the server version. Exit 0 means identical;
 *       exit 1 lists every difference.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Made by hand in the dashboard: no migration creates them, so staging builds them from the baseline. */
export const HAND_MADE = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks", "interest_signups"];
/** Made by the repo's migrations. */
export const FROM_MIGRATIONS = ["pvp_rooms", "pvp_matches", "feedback_reports"];
export const TCG_AND_SITE = [...HAND_MADE, ...FROM_MIGRATIONS];
/** The public functions the TCG migrations create. */
export const TCG_FUNCTIONS = ["join_pvp_room(p_code text)", "touch_updated_at()"];

const STRUCTURE_FILE = "supabase/staging/production-structure.json";
const BASELINE_FILE = "supabase/staging/tcg_baseline.sql";

/** RFC 4180 CSV, as the Supabase SQL editor downloads it (quoted fields may hold newlines). */
export function parseCsv(text) {
  const records = [];
  let record = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { record.push(field); field = ""; }
    else if (c === "\n") { record.push(field); records.push(record); record = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || record.length > 0) { record.push(field); records.push(record); }
  const [header, ...body] = records;
  if (!header) return [];
  return body
    .filter((r) => !(r.length === 1 && r[0] === ""))
    .map((r) => Object.fromEntries(header.map((h, k) => [h, r[k] ?? ""])));
}

const normalise = (definition) => String(definition).replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "");

/** Capture rows from a CSV text, or from the rows of a query result. */
export function captureRows(input) {
  const raw = typeof input === "string" ? parseCsv(input) : input;
  const rows = raw.map((r) => ({
    step: Number(r.step),
    kind: String(r.kind),
    object: String(r.object),
    definition: normalise(r.definition),
  }));
  if (rows.length === 0 || rows.some((r) => !Number.isInteger(r.step) || r.kind === "undefined")) {
    throw new Error("Not a schema capture: expected the columns step, kind, object, definition.");
  }
  return rows;
}

/** The table a capture row belongs to, or null for project-wide rows. */
export function tableOf(row) {
  const o = row.object;
  switch (row.step) {
    case 5: case 14: return o;
    case 6: case 7: case 8: case 9: case 13: return o.split(".")[0];
    case 10: return o.startsWith("public.") ? o.split(".")[1] : null;
    case 12: return o.split(" -> ")[0];
    case 15: { const m = / -> public\.(.+)$/.exec(o); return m ? m[1] : null; }
    default: return null;
  }
}

const byKey = (a, b) => (a.step - b.step) || (a.object < b.object ? -1 : a.object > b.object ? 1 : 0);

/**
 * The rows that define the given tables (and the TCG functions), sorted. Row
 * counts (step 20, supabase/verify/row_counts.sql) are always kept, so a backup's
 * before and after compare the same way.
 */
export function structure(rows, tables = TCG_AND_SITE, functions = TCG_FUNCTIONS) {
  return rows
    .filter((r) => r.step === 20 || (r.step === 11 ? functions.includes(r.object) : tables.includes(tableOf(r))))
    .sort(byKey);
}

/** Every difference between two captures, keyed by step, kind and object. */
export function compare(expected, actual) {
  const key = (r) => `${r.step} ${r.kind} ${r.object}`;
  const e = new Map(expected.map((r) => [key(r), r.definition]));
  const a = new Map(actual.map((r) => [key(r), r.definition]));
  const missing = [...e.keys()].filter((k) => !a.has(k)).sort();
  const extra = [...a.keys()].filter((k) => !e.has(k)).sort();
  const changed = [...e.keys()].filter((k) => a.has(k) && a.get(k) !== e.get(k)).sort()
    .map((k) => ({ key: k, expected: e.get(k), actual: a.get(k) }));
  return { missing, extra, changed, identical: missing.length + extra.length + changed.length === 0 };
}

const PLAIN = /^[a-z_][a-z0-9_]*$/;
const RESERVED = new Set(["all", "analyse", "analyze", "and", "any", "array", "as", "asc", "check", "collate", "column",
  "constraint", "create", "default", "desc", "distinct", "do", "else", "end", "false", "for", "foreign", "from", "grant",
  "group", "having", "in", "into", "limit", "not", "null", "offset", "on", "only", "or", "order", "primary",
  "references", "select", "table", "then", "to", "true", "union", "unique", "user", "using", "when", "where", "with"]);
const ident = (name) => (PLAIN.test(name) && !RESERVED.has(name) ? name : `"${name.replace(/"/g, '""')}"`);

/** Fails loudly on anything the generator cannot reproduce exactly, rather than dropping it. */
function assertReproducible(rows) {
  const migrations = readMigrations();
  const problems = [];
  for (const r of rows) {
    if (r.step === 5 && !TCG_AND_SITE.includes(r.object) && !createdBy(migrations, "table", r.object)) {
      problems.push(`public.${r.object} is in production but is neither a known TCG table nor created by a migration`);
    }
    if (r.step === 11) {
      const name = r.object.split("(")[0];
      if (!TCG_FUNCTIONS.includes(r.object) && !createdBy(migrations, "function", name)) {
        problems.push(`function public.${r.object} was made by hand: add it to the baseline by hand`);
      }
    }
    if (HAND_MADE.includes(tableOf(r))) {
      if (r.step === 10) problems.push(`trigger ${r.object} is on a hand-made table: add it to the baseline by hand`);
      if (r.step === 6 && /generated \(stored\)/.test(r.definition)) {
        problems.push(`column ${r.object} is generated: the capture has no expression for it`);
      }
    }
  }
  if (problems.length) throw new Error(`Cannot generate the baseline:\n  - ${problems.join("\n  - ")}`);
}

function readMigrations() {
  const dir = path.join(ROOT, "supabase/migrations");
  return readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => readFileSync(path.join(dir, f), "utf8")).join("\n");
}

function createdBy(migrations, kind, name) {
  const re = kind === "table"
    ? new RegExp(`create table (?:if not exists )?public\\.${name}\\b`, "i")
    : new RegExp(`create (?:or replace )?function public\\.${name}\\s*\\(`, "i");
  return re.test(migrations);
}

/** The staging baseline SQL for the hand-made tables, from production's captured structure. */
export function baselineSql(recorded) {
  const rows = recorded.rows;
  assertReproducible(rows);
  const of = (table, step) => rows.filter((r) => r.step === step && tableOf(r) === table).sort(byKey);
  const out = [];
  for (const t of HAND_MADE) {
    const relation = of(t, 5)[0];
    if (!relation) throw new Error(`public.${t} is missing from the capture`);
    const owner = /owner (\S+?);/.exec(relation.definition)?.[1] ?? "postgres";
    const columns = of(t, 6).map((r) => {
      const name = r.object.replace(/^[^.]+\.\d{3} /, "");
      return `  ${ident(name)} ${r.definition}`;
    });
    const constraints = of(t, 7).map((r) => `  constraint ${ident(r.object.slice(t.length + 1))} ${r.definition}`);
    const constraintNames = new Set(of(t, 7).map((r) => r.object.slice(t.length + 1)));
    out.push(`-- ${t} ${"-".repeat(Math.max(3, 74 - t.length))}`);
    out.push(`create table public.${t} (\n${[...columns, ...constraints].join(",\n")}\n);`);
    for (const r of of(t, 8)) {
      if (!constraintNames.has(r.object.slice(t.length + 1))) out.push(`${r.definition};`);
    }
    if (/RLS on/.test(relation.definition)) out.push(`alter table public.${t} enable row level security;`);
    if (/\(forced\)/.test(relation.definition)) out.push(`alter table public.${t} force row level security;`);
    for (const r of of(t, 9)) out.push(`create policy ${ident(r.object.slice(t.length + 1))} on public.${t}\n  ${r.definition};`);
    const grants = of(t, 12).map((r) => ({ grantee: r.object.split(" -> ")[1], privileges: r.definition }))
      .filter((g) => g.grantee !== owner);
    const grantees = [...new Set(["anon", "authenticated", "service_role", ...grants.map((g) => g.grantee)])];
    out.push(`revoke all on table public.${t} from ${grantees.map(ident).join(", ")};`);
    for (const g of grants) out.push(`grant ${g.privileges.toLowerCase()} on table public.${t} to ${ident(g.grantee)};`);
    for (const r of of(t, 13)) {
      const [target, grantee] = r.object.split(" -> ");
      const column = target.slice(t.length + 1);
      out.push(`grant ${r.definition.toLowerCase()} (${ident(column)}) on table public.${t} to ${ident(grantee)};`);
    }
    for (const r of of(t, 15)) out.push(`alter publication ${ident(r.object.split(" -> ")[0])} add table public.${t};`);
    out.push("");
  }
  return `${baselineHeader(recorded)}
begin;

do $$
begin
  if ${HAND_MADE.map((t) => `to_regclass('public.${t}') is not null`).join("\n     or ")} then
    raise exception 'Refusing: TCG tables already exist here. This file is for an EMPTY staging project, never production.';
  end if;
  if exists (select 1 from auth.users) then
    raise exception 'Refusing: this project already has accounts. Use a new, empty staging project.';
  end if;
end
$$;

${out.join("\n")}
commit;
`;
}

function baselineHeader(recorded) {
  return `-- ════════════════════════════════════════════════════════════════════════════
-- STAGING ONLY: the hand-made TCG and site tables, for an EMPTY staging project.
-- GENERATED from production's schema capture of ${recorded.capturedOn} (Postgres ${recorded.serverVersion}).
-- Do not edit by hand. Regenerate with:
--   node scripts/staging/capture.mjs baseline <capture.csv> --preflight <preflight.csv>
--
-- NOT a migration, and it must never become one. Production already has these
-- tables (made by hand in the dashboard before migrations existed). It refuses
-- any project that already has TCG tables or accounts, so it can't touch
-- production.
--
-- Staging setup order (docs/staging.md):
--   1. this file;
--   2. every file in supabase/migrations/, in filename order (PvP, feedback,
--      PvP grants, then the manga platform);
--   3. synthetic data: node scripts/staging/seed-synthetic.mjs.
--
-- Proof: packages/core/test/production-structure.test.ts builds 1 and 2 on
-- Postgres and runs schema_capture.sql on it. The output must equal
-- production's for all nine TCG and site tables and their functions (columns,
-- constraints, indexes, RLS, policies, triggers, grants, Realtime). The read-only
-- preflight's fingerprints must equal production's too.
-- ════════════════════════════════════════════════════════════════════════════
`;
}

/** What gets committed: production's TCG and site structure (no row data). */
export function recordStructure(captureCsv, preflightCsv, capturedOn) {
  const rows = captureRows(captureCsv);
  if (rows.find((r) => r.step === 0)?.definition !== "on") {
    throw new Error("Step 0 is not \"on\": the capture did not run read-only. Rerun it as the file says.");
  }
  const fingerprints = {};
  if (preflightCsv) {
    for (const r of parseCsv(preflightCsv)) {
      if (r.kind === "TCG fingerprint") fingerprints[r.object] = r.detail;
    }
  }
  return {
    source: "supabase/verify/schema_capture.sql, run read-only on production. Definitions only, no row data.",
    capturedOn,
    serverVersion: rows.find((r) => r.step === 1)?.definition ?? "unknown",
    preflightFingerprints: fingerprints,
    rows: structure(rows),
  };
}

function load(file) {
  const text = readFileSync(file, "utf8");
  return file.endsWith(".json") ? JSON.parse(text).rows : captureRows(text);
}

function main(argv) {
  const [command, ...rest] = argv;
  const flag = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest.splice(i, 2)[1] : undefined;
  };
  if (command === "baseline") {
    const preflight = flag("--preflight");
    const [captureFile] = rest;
    if (!captureFile) throw new Error("Usage: capture.mjs baseline <capture.csv> [--preflight <preflight.csv>]");
    const capturedOn = new Date().toISOString().slice(0, 10);
    const recorded = recordStructure(readFileSync(captureFile, "utf8"), preflight && readFileSync(preflight, "utf8"), capturedOn);
    writeFileSync(path.join(ROOT, STRUCTURE_FILE), `${JSON.stringify(recorded, null, 2)}\n`);
    writeFileSync(path.join(ROOT, BASELINE_FILE), baselineSql(recorded));
    console.log(`Wrote ${STRUCTURE_FILE} (${recorded.rows.length} rows) and ${BASELINE_FILE}.`);
    return 0;
  }
  if (command === "compare") {
    const all = rest.includes("--all");
    const [expectedFile, actualFile] = rest.filter((a) => a !== "--all");
    if (!expectedFile || !actualFile) throw new Error("Usage: capture.mjs compare <expected> <actual> [--all]");
    const pick = (rows) => (all ? rows.filter((r) => r.step !== 1).sort(byKey) : structure(rows));
    const result = compare(pick(load(expectedFile)), pick(load(actualFile)));
    if (result.identical) {
      console.log("Identical.");
      return 0;
    }
    for (const k of result.missing) console.log(`MISSING  ${k}`);
    for (const k of result.extra) console.log(`EXTRA    ${k}`);
    for (const c of result.changed) console.log(`CHANGED  ${c.key}\n  expected: ${c.expected}\n  actual:   ${c.actual}`);
    return 1;
  }
  console.log("Usage: capture.mjs baseline <capture.csv> [--preflight <preflight.csv>] | compare <expected> <actual> [--all]");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
