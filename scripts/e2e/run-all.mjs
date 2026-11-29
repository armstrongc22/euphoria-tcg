// Runs the staging browser suites in order and prints one summary (scripts/e2e/README.md).
//   node scripts/e2e/run-all.mjs                 # every suite
//   node scripts/e2e/run-all.mjs reader checkout # some of them, in the order given
// Each suite's full output is saved to E2E_OUT/logs/<suite>.log. Exits non-zero if any check failed.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUT } from "./lib/env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ALL = ["isolation", "ownership", "admin", "reader", "checkout", "lifecycle", "refunds"];
const picked = process.argv.slice(2);
const bad = picked.filter((s) => !ALL.includes(s));
if (bad.length) throw new Error(`Unknown suite(s): ${bad.join(", ")}. Suites: ${ALL.join(", ")}`);
const suites = picked.length ? picked : ALL;
const logs = path.join(OUT, "logs");
mkdirSync(logs, { recursive: true });

const rows = [];
for (const suite of suites) {
  console.log(`\n━━ ${suite} ━━`);
  const t0 = Date.now();
  const output = await new Promise((resolve) => {
    let text = "";
    const child = spawn(process.execPath, [path.join(HERE, `${suite}.mjs`)], { env: process.env });
    const tee = (d) => { text += d; process.stdout.write(d); };
    child.stdout.on("data", tee);
    child.stderr.on("data", tee);
    child.on("close", (exitCode) => resolve({ text, exitCode }));
  });
  writeFileSync(path.join(logs, `${suite}.log`), output.text);
  const m = /(\d+)\/(\d+) passed\s*$/.exec(output.text.trim());
  const failed = output.text.split(/\r?\n/).filter((l) => l.startsWith("FAIL")).map((l) => l.slice(6));
  rows.push({ suite, passed: m ? `${m[1]}/${m[2]}` : "did not finish", ok: !!m && m[1] === m[2] && output.exitCode === 0, failed, s: Math.round((Date.now() - t0) / 1000) });
}

console.log("\n━━ summary ━━");
for (const r of rows) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.suite.padEnd(10)} ${r.passed.padEnd(16)} ${r.s}s`);
  for (const f of r.failed) console.log(`        ✗ ${f.slice(0, 160)}`);
}
console.log(`logs: ${logs}`);
process.exitCode = rows.every((r) => r.ok) ? 0 : 1;
