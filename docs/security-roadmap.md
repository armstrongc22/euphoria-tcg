# Security roadmap

The open security work across the TCG and the manga platform, each with the gate it must clear before it blocks
something. The fixed findings of the 2026-11-29 audit are in `JANUARY_LAUNCH_CHECKLIST.md` §15.4. Last updated
2026-11-29.

| ID | Issue | Risk today | Gate | Status |
|---|---|---|---|---|
| **SR-1** | TCG reward cards are granted by the browser | Low: cards have no value | **Must be done before any paid card, Premium-exclusive card, or reward with monetary value** | Open. Design below. |
| **SR-2** | The manga Worker's Supabase service key | Low (scoped in code) | Database half before launch, with approval | Code scope **done**; database revoke **proposed** |
| **SR-3** | Supabase legacy `anon` / `service_role` keys deprecated "early 2027" | Medium (deadline) | Before Supabase disables them | Worker ready for `sb_secret_`; steps below |
| **SR-4** | Production TCG schema differs from its documentation (`match_history` has 5 policies, not 3; `profiles` unknown) | **Unknown** until captured | Before staging is trusted for TCG tests | Capture script ready; owner runs it (`production-schema.md`) |
| SR-5 | No full script Content-Security-Policy | Low | After launch (needs browser testing) | Open (§15.4 #4) |
| SR-6 | No global WAF rate limit on `/api/` and `/media/` | Low | Launch | Owner step (§11.10) |
| SR-7 | 14 dev-tooling npm advisories (vitest, vite, esbuild, wrangler, sharp) | Dev machine and CI only | Separate change | Open (§15.4) |

## SR-1: server-authorized card distribution

**What happens now.** The TCG's `saveReward` (ENGINE_LOCK §4) inserts into `owned_cards` and `reward_events` with
the player's own session. The insert policies only check `auth.uid() = user_id`. Eligibility (a reward every 5th
win) is worked out in the browser from `match_history`, which the browser also writes. So any signed-in player can
skip the game and call the API directly with the public anon key and their own token. They can:
- give themselves any card, with any `source`, any number of times;
- add any number of wins to `match_history`, and so unlock every milestone.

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
2. **One server path grants cards.** Either a SECURITY DEFINER function (`claim_reward(milestone)`) or a Worker
   endpoint. It must:
   - work out eligibility from server-trusted facts;
   - record the options it offered;
   - accept only one of them;
   - write both rows in one transaction;
   - be idempotent per (player, milestone).
3. **Server-trusted match results.** Results the browser reports can't be trusted. The options are:
   - count only server-verified matches (PvP already runs through `join_pvp_room` and `pvp_matches`);
   - re-simulate a recorded action log on the server (the engine is deterministic, with a seeded RNG);
   - stop tying valuable rewards to self-reported wins.
4. **Paid and Premium cards never use the reward path.** Only the server grants them, from a Stripe webhook or an
   entitlement check, with a `source` value (`purchase`, `premium`) that no browser can write.
5. **Existing cards stay.** Their history can't be proved, so they remain beta cards (`source = 'reward'`) and are
   never converted into anything with value.
6. **Audit.** Constrain `source`. Server-written `reward_events` become the log. Add a periodic check for
   impossible histories (rewards without matching wins).

The same class of issue applies to `match_history` itself: stats and any future leaderboard are self-reported until
step 3 exists.

## SR-2: the manga backend's service key

**Where it lives.** Only in the manga Worker: a Worker secret in production, and `apps/edge/.dev.vars` locally. The
TCG and the site use the public anon key only. The dev servers now refuse to start, and every build refuses, if a
secret key sits in `VITE_SUPABASE_ANON_KEY` (`scripts/lib/supabase-dev-guard.ts`).

**What it reaches (verified 2026-11-29).** Every database call in the Worker goes through one function,
`PostgrestClient.request`, which now checks an allow-list (`apps/edge/src/db.ts`, `WORKER_TABLES` and
`WORKER_RPCS`):
- **10 tables:** `analytics_events`, `billing_customers`, `billing_disputes`, `billing_invoices`, `billing_refunds`,
  `email_verification_tokens`, `media_assets`, `reader_accounts`, `site_settings`, `subscriptions`;
- **8 functions:** `active_access_grant`, `consume_email_verification`, `has_premium_access`, `is_admin`,
  `manga_manifest_source`, `media_public_asset`, `stripe_event_begin`, `stripe_event_finish`.

All 18 are manga or billing objects, and no TCG or site table is reachable. Table names are literals in `db.ts`,
never taken from a request, and request values are URL-encoded into filters. A path outside the list is refused
before anything is sent. `apps/edge/test/target.test.ts` checks three things:
- the list equals what `db.ts` uses;
- every entry is created by the manga migration;
- TCG tables, `join_pvp_room`, path tricks and admin-only functions are refused.

`is_admin` runs with the caller's own token, so Postgres applies the MFA rule to that session.

**What code can't reduce.** The key itself still has Postgres-level power: it bypasses RLS on every table. A leak
would bypass the Worker's allow-list. Three options:

| Option | Reduces | Recommendation |
|---|---|---|
| (a) **Make TCG tables read-only for `service_role`** (`supabase/proposed/tcg_tables_read_only_for_service_role.sql`) | What any server key can do: no insert, update, delete or truncate on the 9 TCG and site tables. RLS can't do this, but table privileges bind even `service_role`. | **Yes, with approval.** Proved on Postgres: manga writes, players' own rows, the progression reset, account-deletion cascades and PvP all still work. Run it on staging first, then production, as a migration. The preflight's grants fingerprint changes for those tables, which is expected, so record a new baseline. |
| (b) **A dedicated secret key** (`sb_secret_…`, named `manga-worker`) instead of the legacy JWT | Blast radius. It can be revoked alone, and the legacy key can only be rotated by rotating the JWT secret, which signs every player out. It has the same privileges as `service_role`, so (a) is still what limits privilege. | **Yes, at launch.** The Worker already sends it correctly (`apikey` header only, as Supabase requires). |
| (c) A custom Postgres role through minted JWTs | Privilege, in theory | **No.** Supabase doesn't document it as a supported pattern. It needs the JWT signing secret in the Worker, which is more powerful than the service key, and it changes protected auth (ENGINE_LOCK). |

## SR-3: legacy key deprecation

Supabase says it is deprecating the legacy `anon` and `service_role` keys in early 2027. New keys don't revoke the
old ones; the old ones stay valid until they are disabled.
1. **Worker, at launch.** In production, create a secret key named `manga-worker` and set it as the Worker secret
   `SUPABASE_SERVICE_ROLE_KEY`. Check `/api/health` and a reader flow. Nothing else changes.
2. **Site and TCG, a separate task.** Both ship the legacy anon key. Switching `VITE_SUPABASE_ANON_KEY` to the
   publishable key (`sb_publishable_…`) is a value change, but it touches protected auth configuration
   (ENGINE_LOCK §4), so it gets its own plan and a staging test.
3. **Only then** disable the legacy keys in the dashboard.
