# Security roadmap

The open security work across the TCG and the manga platform, each with the gate it must clear. The fixed findings of
the 2026-11-29 audit are in `JANUARY_LAUNCH_CHECKLIST.md` §15.4. Last updated 2026-11-29, after production's schema
capture.

| ID | Issue | Risk today | Gate | Status |
|---|---|---|---|---|
| **SR-1** | TCG reward cards are granted by the browser | Low: cards have no value | **Must be done before any paid card, Premium-exclusive card, or reward with monetary value** | Open. Design below; its server path is proved compatible with SR-2(a). |
| **SR-2** | Server permissions: the manga Worker's Supabase service key | Low (scoped in code) | (a) before launch, with approval; (d) after launch | Code scope **done**. (a) **approved for staging only**. (d) designed and proved locally. |
| **SR-3** | Supabase legacy `anon` / `service_role` keys deprecated "early 2027" | Medium (deadline) | Before Supabase disables them | Worker ready for `sb_secret_`; steps below |
| SR-4 | Production TCG schema differs from its documentation | — | — | **Closed 2026-11-29.** Captured and explained, with no exposure; staging proved identical (`production-schema.md`). |
| SR-5 | No full script Content-Security-Policy | Low | After launch (needs browser testing) | Open (§15.4 #4) |
| SR-6 | No global WAF rate limit on `/api/` and `/media/` | Low | Launch | Owner step (§11.10) |
| SR-7 | 14 dev-tooling npm advisories (vitest, vite, esbuild, wrangler, sharp) | Dev machine and CI only | Separate change | Open (§15.4) |
| **SR-8** | PvP: a player can seat another player in their room or match without that player joining | Low: no data is read, PvP has no rewards | **Before PvP results feed anything** (rewards, rankings) | Fix (`supabase/proposed/pvp_integrity.sql`) approved for staging and applied there 2026-11-29 (access matrix 0 FINDING). Production needs separate approval (ENGINE_LOCK). The production migration and rollback are prepared, not applied: `docs/production-fixes.md` |
| **SR-9** | Managed Payments: live activation unconfirmed | Launch blocker for live checkout | Before live checkout | **External dependency.** Open until confirmed in the Dashboard or by Stripe Support |

## SR-1: server-authorized card distribution

**What happens now.** The TCG's `saveReward` (ENGINE_LOCK §4) inserts into `owned_cards` and `reward_events` with
the player's own session. The insert policies only check `auth.uid() = user_id`. Eligibility (a reward every 5th
win) is worked out in the browser from `match_history`, which the browser also writes. So any signed-in player can
skip the game and call the API directly with the public anon key and their own token. They can:
- give themselves any card, with any `source` (production has no check on it), any number of times;
- add any number of wins to `match_history`, and so unlock every milestone.

Production's capture also shows a unique index on `reward_events (user_id, milestone)`. A player can record each
milestone number once, but nothing checks that the number was earned.

**Why that is acceptable today.** Cards unlock nothing outside the game: no money, no Premium, no trading, no prizes.
The beta's progression is effectively on the honour system.

**The gate (hard rule).** None of the following ships until SR-1 is done and the owner has signed it off:
- paid cards or card packs;
- Premium-exclusive cards, or any card tied to the manga subscription;
- trading, gifting or a marketplace between players;
- leaderboards or tournaments with prizes;
- anything a card can be converted into, money or Premium.

**Required design.** This is its own isolated task under ENGINE_LOCK, with a written plan and updated tests. It
changes protected behaviour: the `saveReward` read-back and `resetProgression`.
1. **Close the browser's write path.** Drop the insert policies on `owned_cards` and `reward_events`, and revoke
   INSERT from `authenticated`. Reads stay. Whether the starter-switch reset may still delete cards is a decision
   for the owner: once cards have value, the reset must never delete paid ones.
2. **One server path grants cards:** a SECURITY DEFINER function (`claim_reward(milestone)`) called with the
   player's own session. It must:
   - work out eligibility from server-trusted facts;
   - record the options it offered;
   - accept only one of them;
   - write both rows in one transaction;
   - be idempotent per (player, milestone).

   **It is compatible with SR-2(a), and proved:** `packages/core/test/server-permissions.test.ts` builds this shape
   under the service_role restriction. The function is owned by a dedicated role `tcg_rewards`, which holds INSERT on
   the two reward tables and nothing else, so a bug in it can't reach any other table. Results:
   - a signed-in player receives a card through it;
   - anon and the server key can't call it;
   - its owner can't touch `profiles`.

   On Supabase, three things to verify on staging first:
   - the `postgres` role creates roles without SET membership in them, so `grant tcg_rewards to postgres` comes
     before `alter function … owner to tcg_rewards`;
   - the owner needs CREATE on the function's schema;
   - if step 1 removes the insert policies, the owner role needs BYPASSRLS or its own insert policy.
3. **Server-trusted match results.** Results the browser reports can't be trusted, and **neither can PvP's** today:
   players write `pvp_matches` themselves, including the winner (SR-8). The options are:
   - re-simulate a recorded action log on the server (the engine is deterministic, with a seeded RNG). PvP already
     records one;
   - have a server referee PvP;
   - stop tying valuable rewards to match results.
4. **Paid and Premium cards never use the reward path.** Only the server grants them, from a Stripe webhook or an
   entitlement check, with a `source` value (`purchase`, `premium`) that no browser can write.
5. **Existing cards stay.** Their history can't be proved, so they remain beta cards (`source = 'reward'`) and are
   never converted into anything with value.
6. **Audit.** Constrain `source` with a check. Server-written `reward_events` become the log. Add a periodic check for
   impossible histories (rewards without matching wins).

The same class of issue applies to `match_history` itself: stats and any future leaderboard are self-reported until
step 3 exists.

## SR-2: server permissions

**Where the key lives.** The service key is only in the manga Worker: a Worker secret in production, and
`apps/edge/.dev.vars` locally. The TCG and the site use the public anon key only. The dev servers refuse to start, and
every build refuses, if a secret key sits in `VITE_SUPABASE_ANON_KEY` (`scripts/lib/supabase-dev-guard.ts`).

**What it reaches (verified 2026-11-29).** Every database call in the Worker goes through one function,
`PostgrestClient.request`, which checks an allow-list (`apps/edge/src/db.ts`, `WORKER_TABLES` and `WORKER_RPCS`):
- **10 tables:** `analytics_events`, `billing_customers`, `billing_disputes`, `billing_invoices`, `billing_refunds`,
  `email_verification_tokens`, `media_assets`, `reader_accounts`, `site_settings`, `subscriptions`;
- **8 functions:** `active_access_grant`, `consume_email_verification`, `has_premium_access`, `is_admin`,
  `manga_manifest_source`, `media_public_asset`, `stripe_event_begin`, `stripe_event_finish`.

None of them is a TCG or site table. A path outside the list is refused before anything is sent
(`apps/edge/test/target.test.ts`).

**What Supabase allows (checked in its docs, 2026-11-29).**
- **Every API key resolves to a built-in Postgres role, and no key can be scoped.** All secret keys are
  `service_role`, and "policies never apply to a secret key". Separate secret keys per component limit the blast
  radius, because each can be revoked alone. They don't limit privilege.
- **A custom role through the Data API** needs a JWT whose `role` claim names it. Since signing keys, a project can
  import its own private key and mint such JWTs. That key could also mint `service_role`, so it is more powerful than
  the key it would replace. Not recommended.
- **Table privileges bind every role**, `service_role` included (BYPASSRLS lifts RLS, never grants). That is what (a)
  and (d) build on.

| Option | What it limits | Recommendation |
|---|---|---|
| (a) **Make TCG tables read-only for `service_role`** (`supabase/proposed/tcg_tables_read_only_for_service_role.sql`) | What any server key can do: no insert, update, delete or truncate on the 9 TCG and site tables | **Approved for staging only (2026-11-29).** The file refuses any project with a real account. On Postgres, these all still work: manga writes, players' own rows, the progression reset, account-deletion cascades, PvP, and the SR-1 server path. Production needs its own approval after the staging run. Then the guard comes out, the file becomes a migration, and the preflight's grants fingerprint gets a new baseline. That production version and its rollback are prepared, not applied: `supabase/proposed/production/`, procedure in `docs/production-fixes.md`. |
| (b) **A dedicated secret key** (`sb_secret_…`, named `manga-worker`) instead of the legacy JWT | Blast radius: it can be revoked alone. Same privileges as `service_role`. | **Yes, at launch.** The Worker already sends it correctly (`apikey` header only). |
| (c) A custom Postgres role through minted JWTs | In theory, privilege | **No.** The minting key can mint `service_role`, and it changes protected auth (ENGINE_LOCK). |
| (d) **A product-specific database role, `manga_worker`** (`supabase/proposed/manga_worker_role.sql`), reached over SQL through Cloudflare Hyperdrive | **Privilege, per product.** Grants exactly the Worker's allow-list. It can't read or change a single TCG row, and it gets nothing a future migration creates unless a grant names it. | **The long-term solution, after launch.** Proved locally: the grants equal the allow-list, the Worker's work runs, and every TCG table and out-of-scope manga object is refused. Cost: Hyperdrive is free (100,000 queries/day). The Worker's data layer moves from PostgREST to SQL. The connection must be tested on staging: Supabase's Hyperdrive page recommends the direct connection, which is IPv6-only on Free, and whether Hyperdrive reaches it is unconfirmed. The role's password is set in the SQL editor and stored only in Hyperdrive, never in git. |
| (e) **One owner role per privileged TCG operation** (`tcg_rewards`, SR-1) | Privilege, per function | **Yes, with SR-1.** Proved locally. |
| (f) Revoke TRUNCATE, REFERENCES and TRIGGER from `anon` and `authenticated` on the TCG tables | Privileges the Data API can't use anyway (it never issues those commands) | Optional defence in depth; bundle it with (a) if approved. |

Together, (a), (b), (d) and (e) give each product its own server permissions:
- the manga Worker reaches only manga objects;
- TCG rewards go through one narrow function;
- `service_role` is left for the dashboard and support tooling, and can't write player data.

## SR-3: legacy key deprecation

Supabase says it is deprecating the legacy `anon` and `service_role` keys in early 2027. New keys don't revoke the
old ones; the old ones stay valid until they are disabled.
1. **Worker, at launch.** In production, create a secret key named `manga-worker` and set it as the Worker secret
   `SUPABASE_SERVICE_ROLE_KEY`. Check `/api/health` and a reader flow. Nothing else changes.
2. **Site and TCG, a separate task.** Both ship the legacy anon key. Switching `VITE_SUPABASE_ANON_KEY` to the
   publishable key (`sb_publishable_…`) is a value change, but it touches protected auth configuration
   (ENGINE_LOCK §4), so it gets its own plan and a staging test.
3. **Only then** disable the legacy keys in the dashboard.

## SR-8: PvP integrity

Details and proof: `production-schema.md`, "One integrity gap". In short:
- a new room can name an opponent;
- a participant can rewrite `player_two`;
- the match insert policy's subquery compares the room with itself.

The proposed fix (`supabase/proposed/pvp_integrity.sql`) does three things:
- new rooms start with no opponent;
- the match policy compares the match with the room;
- a trigger stops direct updates from changing who is in a room or match.

`join_pvp_room` and every client flow keep working (`access-matrix.test.ts`). The owner approved it for staging, and
it was applied there on 2026-11-29: the access matrix's three `FINDING` rows turned `OK` (0 FINDING, 77 OK). The
file still refuses any project with real accounts. Production needs the owner's separate approval, because ENGINE_LOCK
protects match behaviour; then the guard is removed and the file moves into `supabase/migrations/`.

An existing bug in the same area: **a seated opponent can't leave a room**, because the update policy's WITH CHECK
refuses `player_two = null`, and `leaveRoom` ignores the error. That one fix belongs to the TCG owner, as a policy
change or a `leave_pvp_room` function. The proposed trigger already allows that leave.

## SR-9: Managed Payments live activation (external dependency)

The sandbox proves the integration, not the live account (`payment-methods.md`, "Live activation"). It stays open
until one of these confirms it:
- the live Dashboard's Settings → Managed Payments page shows it active, with no pending review or action;
- or Stripe Support confirms it in writing.

**No live Checkout Session and no real transaction is created to test it** (owner, 2026-11-29). The first real
invoice at launch must still show `issuer: stripe` and tax liability "Managed Payments".
