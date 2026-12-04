// @vitest-environment node
/**
 * Server permissions, now and long term (docs/security-roadmap.md, SR-1 and SR-2):
 *   - the TCG read-only restriction for service_role runs on staging only;
 *   - a legitimate server path for TCG rewards still works under it;
 *   - a product-specific role (manga_worker) reaches only the Worker's own objects.
 */
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ADMIN_UNLOCK, asUser, code, count, MANGA, read, tcgSchema } from "./supabase-pglite";

const READ_ONLY = read("supabase/proposed/tcg_tables_read_only_for_service_role.sql");
const MANGA_WORKER = read("supabase/proposed/manga_worker_role.sql");
const DB_TS = read("apps/edge/src/db.ts");

const PLAYER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const TCG = ["profiles", "match_history", "owned_cards", "reward_events", "active_decks", "feedback_reports",
  "pvp_rooms", "pvp_matches", "interest_signups"];

async function project(): Promise<PGlite> {
  const email = "player@example.com";
  const db = await tcgSchema();
  await db.exec(MANGA);
  await db.exec(ADMIN_UNLOCK);
  await db.exec(`
    insert into auth.users (id, email) values ('${PLAYER}', '${email}'), ('${OTHER}', 'other@example.com');
    insert into public.profiles (id, email, selected_faction) values ('${PLAYER}', '${email}', 'Monk');
    insert into public.owned_cards (user_id, card_slug) values ('${PLAYER}', 'monk-reward-1');
  `);
  return db;
}

const setOf = (name: string) =>
  [...DB_TS.split(`export const ${name}`)[1]!.split("]);")[0]!.matchAll(/"([a-z_0-9]+)"/g)].map((m) => m[1]!).sort();

describe("TCG tables read-only for service_role: approved for staging only", { timeout: 60_000 }, () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await project();
  }, 60_000);

  it("refuses a project with any real account, and changes nothing there", async () => {
    await asUser(db, null);
    await db.exec("insert into auth.users (id, email) values (gen_random_uuid(), 'someone@gmail.com');");
    await expect(db.exec(READ_ONLY)).rejects.toThrow(/not staging\. Approved for staging only/);
    await db.exec("rollback;");
    await db.exec("set role service_role;");
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug) values ('${PLAYER}', 'x')`)).toBe("");
    await asUser(db, null);
    await db.exec("delete from auth.users where email = 'someone@gmail.com';");
  });

  it("runs on a staging project, where every account uses a reserved test domain", async () => {
    await asUser(db, null);
    await db.exec(READ_ONLY);
    await db.exec("set role service_role;");
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug) values ('${PLAYER}', 'x')`)).toBe("42501");
  });
});

// One project for the reward path and manga_worker: neither suite changes what the other checks.
let restricted: PGlite;

describe("a legitimate server path for TCG rewards survives the restriction (SR-1)", { timeout: 60_000 }, () => {
  let db: PGlite;
  beforeAll(async () => {
    db = restricted = await project();
    await asUser(db, null);
    await db.exec(READ_ONLY);
    // The shape SR-1 asks for: one SECURITY DEFINER function grants cards for the
    // caller. Here it is owned by a dedicated role that holds INSERT on the two
    // reward tables and nothing else, so even a bug in it can't reach other tables.
    await db.exec(`
      create role tcg_rewards nologin bypassrls;
      grant usage on schema public to tcg_rewards;
      grant select, insert on public.owned_cards, public.reward_events to tcg_rewards;
      create function public.claim_reward_demo(p_slug text) returns void
        language plpgsql security definer set search_path = '' as $$
      declare
        caller uuid := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub';
      begin
        if caller is null then raise exception 'not signed in' using errcode = '42501'; end if;
        -- (the real one checks server-trusted eligibility and the options offered first)
        insert into public.owned_cards (user_id, card_slug, source) values (caller, p_slug, 'reward');
        insert into public.reward_events (user_id, player_faction, chosen_slug, option_slugs)
          values (caller, 'Monk', p_slug, array[p_slug]);
      end $$;
      alter function public.claim_reward_demo(text) owner to tcg_rewards;
      revoke all on function public.claim_reward_demo(text) from public, anon, service_role;
      grant execute on function public.claim_reward_demo(text) to authenticated;
      create function public.reward_owner_probe() returns void
        language plpgsql security definer set search_path = '' as $$
      begin update public.profiles set selected_faction = 'Dwarf'; end $$;
      alter function public.reward_owner_probe() owner to tcg_rewards;
    `);
  }, 60_000);

  it("lets a signed-in player receive a card through the function only", async () => {
    await asUser(db, PLAYER);
    expect(await code(db, "select public.claim_reward_demo('dwarf-reward-1')")).toBe("");
    expect(await count(db, "select count(*)::int n from public.owned_cards where card_slug = 'dwarf-reward-1'")).toBe(1);
    await asUser(db, null);
    await db.exec("set role anon;");
    expect(await code(db, "select public.claim_reward_demo('x')")).toBe("42501");
    await asUser(db, null);
    await db.exec("set role service_role;");
    expect(await code(db, "select public.claim_reward_demo('x')")).toBe("42501");
    expect(await code(db, `insert into public.owned_cards (user_id, card_slug) values ('${PLAYER}', 'forged')`)).toBe("42501");
  });

  it("gives the function's owner nothing beyond the two reward tables", async () => {
    await asUser(db, null);
    expect(await code(db, "select public.reward_owner_probe()")).toBe("42501");
  });
});

describe("proposed: manga_worker, a role for the Worker alone (SR-2, long term)", { timeout: 60_000 }, () => {
  let db: PGlite;
  beforeAll(async () => {
    db = restricted;
    await asUser(db, null);
    await db.exec(MANGA_WORKER);
  }, 60_000);

  const asWorker = async () => {
    await asUser(db, null);
    await db.exec("set role manga_worker;");
  };

  it("grants exactly the Worker's allow-list from apps/edge/src/db.ts", async () => {
    await asUser(db, null);
    const tables = (await db.query<{ t: string }>(`select distinct table_name::text t from information_schema.role_table_grants
      where grantee = 'manga_worker' and table_schema = 'public' order by 1`)).rows.map((r) => r.t);
    expect(tables).toEqual(setOf("WORKER_TABLES"));
    const functions = (await db.query<{ f: string }>(`select distinct p.proname::text f from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and exists (select 1 from aclexplode(p.proacl) a
        where a.grantee = 'manga_worker'::regrole and a.privilege_type = 'EXECUTE') order by 1`)).rows.map((r) => r.f);
    expect(functions).toEqual(setOf("WORKER_RPCS"));
  });

  it("does the Worker's work: its tables, its functions, an identity insert", async () => {
    await asWorker();
    for (const t of setOf("WORKER_TABLES")) expect(await code(db, `select 1 from public.${t} limit 1`), t).toBe("");
    expect(await code(db, `insert into public.reader_accounts (user_id) values ('${PLAYER}') on conflict do nothing`)).toBe("");
    expect(await code(db, "insert into public.analytics_events (event) values ('chapter_open')")).toBe("");
    expect(await code(db, `select public.has_premium_access('${PLAYER}'::uuid, false)`)).toBe("");
  });

  it("can't read or change a single TCG row, nor reach manga objects outside its scope", async () => {
    await asWorker();
    for (const t of TCG) {
      expect(await code(db, `select 1 from public.${t} limit 1`), `read ${t}`).toBe("42501");
      expect(await code(db, `delete from public.${t}`), `delete ${t}`).toBe("42501");
    }
    expect(await code(db, "select 1 from public.access_grants limit 1")).toBe("42501");
    expect(await code(db, "select 1 from public.app_admins limit 1")).toBe("42501");
    expect(await code(db, "select public.join_pvp_room('abcdef')")).toBe("42501");
  });
});
