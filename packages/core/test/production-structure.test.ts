// @vitest-environment node
/**
 * Staging reproduces production's real TCG schema. The proof: build staging's
 * setup on Postgres, run the same read-only capture production ran, and compare.
 *
 * Production's structure (definitions only, no row data) is recorded in
 * supabase/staging/production-structure.json. It was taken from the owner's
 * read-only run of supabase/verify/schema_capture.sql on 2026-11-29.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asUser, BASELINE, read, supabaseShell, tcgSchema, type Row } from "./supabase-pglite";
// @ts-expect-error -- plain .mjs script without type declarations
import * as capture from "../../../scripts/staging/capture.mjs";

const CAPTURE = read("supabase/verify/schema_capture.sql");
const PREFLIGHT = read("supabase/verify/manga_preflight.sql");
const ROW_COUNTS = read("supabase/verify/row_counts.sql");
const RESTORE_PREP = read("scripts/backup/restore-test-prep.sql");
const PRODUCTION = JSON.parse(read("supabase/staging/production-structure.json")) as {
  capturedOn: string;
  serverVersion: string;
  preflightFingerprints: Record<string, string>;
  rows: { step: number; kind: string; object: string; definition: string }[];
};

async function runScript(db: Awaited<ReturnType<typeof supabaseShell>>, sql: string): Promise<Row[]> {
  await asUser(db, null);
  const results = await db.exec(sql);
  return results.filter((r) => r.fields.some((f) => f.name === "verdict")).at(-1)!.rows as Row[];
}

describe("staging reproduces production's TCG schema", { timeout: 60_000 }, () => {
  // One staging build for the whole suite: the checks only read it, except the row-count test, which runs last.
  let db: PGlite;
  beforeAll(async () => {
    db = await tcgSchema();
  }, 60_000);

  it("records all nine TCG and site tables and both TCG functions", () => {
    const tables = new Set(PRODUCTION.rows.filter((r) => r.step === 5).map((r) => r.object));
    expect([...tables].sort()).toEqual([...capture.TCG_AND_SITE].sort());
    expect(PRODUCTION.rows.filter((r) => r.step === 11).map((r) => r.object).sort()).toEqual([...capture.TCG_FUNCTIONS].sort());
    expect(Object.keys(PRODUCTION.preflightFingerprints).sort()).toEqual([...capture.TCG_AND_SITE].sort());
  });

  it("commits the baseline exactly as the generator writes it from production's structure", () => {
    // Line endings aside: with core.autocrlf, a Windows checkout writes the file with CRLF.
    expect(BASELINE.replace(/\r\n/g, "\n")).toBe(capture.baselineSql(PRODUCTION));
  });

  it("gives staging (baseline + migrations) production's exact structure, row for row", async () => {
    const staging = capture.structure(capture.captureRows(await runScript(db, CAPTURE)));
    const diff = capture.compare(PRODUCTION.rows, staging);
    expect({ missing: diff.missing, extra: diff.extra, changed: diff.changed }).toEqual({ missing: [], extra: [], changed: [] });
    // Spot checks on the four tables that differed from the READMEs.
    const def = (object: string) => staging.find((r: Row) => r.object === object)?.definition;
    expect(def("match_history.Users can view their own match history")).toBe("as permissive for select to public using ((auth.uid() = user_id))");
    expect(def("reward_events.008 tier")).toBe("text");
    expect(def("owned_cards.006 card_name")).toBe("text");
    expect(def("profiles.004 created_at")).toBe("timestamp with time zone default now()");
    expect(def("supabase_realtime -> public.pvp_rooms")).toBe("published");
  });

  it("matches production's read-only preflight fingerprints too", async () => {
    const rows = (await runScript(db, PREFLIGHT)).filter((r) => r.kind === "TCG fingerprint");
    expect(Object.fromEntries(rows.map((r) => [r.object, r.detail]))).toEqual(PRODUCTION.preflightFingerprints);
  });

  it("finds every kind of difference between two captures", () => {
    const a = [
      { step: 6, kind: "column", object: "t.001 id", definition: "uuid not null" },
      { step: 9, kind: "policy", object: "t.p", definition: "as permissive for select to public using (true)" },
    ];
    const b = [
      { step: 6, kind: "column", object: "t.001 id", definition: "uuid" },
      { step: 8, kind: "index", object: "t.i", definition: "CREATE INDEX i ON public.t USING btree (id)" },
    ];
    expect(capture.compare(a, b)).toEqual({
      missing: ["9 policy t.p"],
      extra: ["8 index t.i"],
      changed: [{ key: "6 column t.001 id", expected: "uuid not null", actual: "uuid" }],
      identical: false,
    });
    expect(capture.compare(a, a).identical).toBe(true);
  });

  it("parses the SQL editor's CSV: quotes, doubled quotes, newlines, CRLF and a BOM", () => {
    const csv = "﻿step,kind,object,definition,verdict\r\n"
      + "11,function,\"f()\",\"CREATE FUNCTION f()\nAS $$ select 'a,\"\"b\"\"' $$\",info\r\n"
      + "0,read-only transaction,transaction_read_only,on,info\r\n";
    const rows = capture.captureRows(csv);
    expect(rows).toEqual([
      { step: 11, kind: "function", object: "f()", definition: "CREATE FUNCTION f()\nAS $$ select 'a,\"b\"' $$" },
      { step: 0, kind: "read-only transaction", object: "transaction_read_only", definition: "on" },
    ]);
    expect(() => capture.captureRows("a,b\n1,2\n")).toThrow(/Not a schema capture/);
  });

  it("counts every table's rows read-only, in a form the compare tool reads (row_counts.sql)", async () => {
    await asUser(db, null);
    await db.exec(`insert into auth.users (id, email) values (gen_random_uuid(), 'p@example.com');
      insert into public.profiles (id, email) select id, email from auth.users;`);
    const rows = await runScript(db, ROW_COUNTS);
    expect(rows[0]).toMatchObject({ step: 0, definition: "on" });
    const counts = Object.fromEntries(rows.filter((r) => r.step === 20).map((r) => [r.object, r.definition]));
    expect(counts).toMatchObject({ "auth.users": "1", "public.profiles": "1", "public.owned_cards": "0" });
    expect(Object.keys(counts)).toEqual(expect.arrayContaining(capture.TCG_AND_SITE.map((t: string) => `public.${t}`)));
    expect(JSON.stringify(rows)).not.toContain("p@example.com");
    const before = capture.structure(capture.captureRows(rows));
    await db.exec("insert into public.owned_cards (user_id, card_slug) select id, 'x' from auth.users;");
    const after = capture.structure(capture.captureRows(await runScript(db, ROW_COUNTS)));
    expect(capture.compare(before, after).changed).toEqual([
      { key: "20 row count public.owned_cards", expected: "0", actual: "1" },
    ]);
    await asUser(db, null);
    expect(await db.exec(`${ROW_COUNTS}\ndelete from public.profiles;`).then(() => "", (e) => e.code)).toBe("25006");
  });

  it("prepares only a local restore-test database, never a Supabase one", async () => {
    await asUser(db, null);
    await expect(db.exec(RESTORE_PREP)).rejects.toThrow(/only in a local database named euphoria_restore_test/);
  });

  it("refuses a capture that did not run read-only, and anything it cannot reproduce exactly", () => {
    expect(() => capture.recordStructure("step,kind,object,definition,verdict\n0,read-only transaction,transaction_read_only,off,CHECK\n"))
      .toThrow(/did not run read-only/);
    const withTrigger = { ...PRODUCTION, rows: [...PRODUCTION.rows,
      { step: 10, kind: "trigger", object: "public.profiles.on_change", definition: "CREATE TRIGGER on_change ..." }] };
    expect(() => capture.baselineSql(withTrigger)).toThrow(/hand-made table/);
    const withFunction = { ...PRODUCTION, rows: [...PRODUCTION.rows,
      { step: 11, kind: "function", object: "grant_cards(n integer)", definition: "function; owner postgres" }] };
    expect(() => capture.baselineSql(withFunction)).toThrow(/made by hand/);
  });
});
