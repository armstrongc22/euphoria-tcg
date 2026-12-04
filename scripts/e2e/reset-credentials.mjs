// Ends a test session by resetting every temporary credential the browser suites use on STAGING:
//   * STAGING_SEED_PASSWORD gets a new random value, written into apps/edge/.dev.vars in place (never printed), and
//     set on the seed accounts (user_metadata.seed = "euphoria-staging") so the next run still works;
//   * every other synthetic account (the suites' per-run accounts) gets a random password that is stored nowhere;
//   * the staging admin's PIN, admin codes and unlocked sessions are deleted (the next admin.mjs run sets a new PIN
//     through the emailed setup code), with the local copy of the PIN in E2E_OUT; any old TOTP factor is removed too;
//   * a password set through the admin API signs the account out everywhere; this checks it on one seed account;
//   * E2E_OUT/state (per-run account passwords) is deleted. Screenshots stay.
// Same guards as the suites: staging only, synthetic accounts only. Prints counts, never a credential.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { ADMIN_EMAIL, DEV_VARS, READERS, adminPin, assertSyntheticProject, authAdmin, authAs, check, rest, signIn, state, summary, vars } from "./lib/env.mjs";

await assertSyntheticProject();
const users = [];
for (let page = 1; page < 50; page++) {
  const batch = (await authAdmin(`admin/users?page=${page}&per_page=200`)).json?.users ?? [];
  users.push(...batch);
  if (batch.length < 200) break;
}
const seedUsers = users.filter((u) => u.user_metadata?.seed === "euphoria-staging");
const others = users.filter((u) => u.user_metadata?.seed !== "euphoria-staging");

// A session that must not survive the reset.
const before = await signIn(READERS.free, vars.STAGING_SEED_PASSWORD);

// 1. New seed password, in .dev.vars and on the seed accounts.
const seedPw = randomBytes(24).toString("base64url");
// The file the suites read (E2E_DEV_VARS, or apps/edge/.dev.vars).
const file = DEV_VARS;
const text = readFileSync(file, "utf8");
if (!/^STAGING_SEED_PASSWORD=.*$/m.test(text)) throw new Error("STAGING_SEED_PASSWORD not found in .dev.vars");
let seeded = 0;
for (const u of seedUsers) if ((await authAdmin(`admin/users/${u.id}`, { method: "PUT", body: { password: seedPw } })).status === 200) seeded++;
writeFileSync(file, text.replace(/^STAGING_SEED_PASSWORD=.*$/m, `STAGING_SEED_PASSWORD=${seedPw}`));
check(`seed accounts: new password set on ${seeded}/${seedUsers.length}, and STAGING_SEED_PASSWORD rotated in .dev.vars`, seeded === seedUsers.length);

// 2. Per-run accounts: random passwords nobody keeps.
let locked = 0;
for (const u of others) if ((await authAdmin(`admin/users/${u.id}`, { method: "PUT", body: { password: randomBytes(24).toString("base64url") } })).status === 200) locked++;
check(`per-run test accounts: ${locked}/${others.length} given passwords that are stored nowhere`, locked === others.length);

// 3. The admin's PIN, codes and unlocked sessions (20261205130000_admin_unlock), and any TOTP factor left from before.
const admin = users.find((u) => u.email === ADMIN_EMAIL);
let pinLeft = -1;
if (admin) {
  for (const t of ["admin_sessions", "admin_codes", "admin_pins"]) {
    const r = await rest(`${t}?user_id=eq.${admin.id}`, { method: "DELETE" });
    if (r.status >= 300) throw new Error(`deleting the staging admin's ${t} failed: HTTP ${r.status}`);
  }
  pinLeft = ((await rest(`admin_pins?user_id=eq.${admin.id}&select=user_id`)).json ?? [null]).length;
}
// The user list leaves factors out; the single-user record has them.
const factors = admin ? (await authAdmin(`admin/users/${admin.id}`)).json?.factors ?? [] : [];
let removed = 0;
for (const f of factors) if ((await authAdmin(`admin/users/${admin.id}/factors/${f.id}`, { method: "DELETE" })).status < 300) removed++;
const leftF = (await authAdmin(`admin/users/${admin?.id}`)).json?.factors ?? [];
adminPin.clear();
check(`staging admin: PIN, codes and unlocks deleted, local PIN deleted; ${removed} old TOTP factor(s) removed`,
  pinLeft === 0 && leftF.length === 0 && adminPin.load() === null, `pins left ${pinLeft}, factors left ${leftF.length}`);

// 4. Old sessions are gone, the new password works.
const refreshed = before.refresh ? await authAs("token?grant_type=refresh_token", null, { method: "POST", body: { refresh_token: before.refresh } }) : { status: 0 };
const oldPw = await signIn(READERS.free, vars.STAGING_SEED_PASSWORD);
const newPw = await signIn(READERS.free, seedPw);
check("a session from before the reset can't be refreshed, the old seed password fails, the new one works",
  refreshed.status >= 400 && oldPw.status === 400 && newPw.status === 200, `refresh ${refreshed.status}, old ${oldPw.status}, new ${newPw.status}`);

// 5. Local run state.
state.clear();
check("E2E_OUT/state (per-run passwords) deleted", state.load("checkout") === null);
summary();
