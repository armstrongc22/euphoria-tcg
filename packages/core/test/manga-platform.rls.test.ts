// @vitest-environment node
/**
 * Real-database verification of the manga platform migration, run against an
 * in-process PostgreSQL (PGlite) with Supabase-like roles, default grants and
 * JWT-claim sessions — the same harness approach as feedback-reports.rls.test.
 *
 * It proves the security model server-side, independent of any UI:
 *   - additive + rerunnable, and protected beta / Founder List tables untouched,
 *   - admin cannot be self-granted and needs a session unlocked by the PIN and an
 *     emailed code (20261205130000_admin_unlock, applied on top here),
 *   - users cannot mark themselves verified, subscribed, or entitled,
 *   - unreleased chapters and ALL page rows are invisible to the public,
 *   - entitlement semantics (status, grace window, livemode, grants),
 *   - webhook idempotency ledger, page ordering RPCs, reporting guards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { beforeEach, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../supabase/migrations/20261126170000_manga_platform.sql",
  ),
  "utf8",
);

// Admin access as production has it: the admin unlock migration on top of this one.
const ADMIN_UNLOCK = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../supabase/migrations/20261205130000_admin_unlock.sql",
  ),
  "utf8",
);

const ADMIN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
/** The admin's signed-in session, unlocked by the PIN and an emailed code. */
const ADMIN_SESSION = "5e551000-0000-4000-8000-aaaaaaaaaaaa";
const USER_A = "11111111-1111-1111-1111-111111111111";
const USER_B = "22222222-2222-2222-2222-222222222222";

const INSUFFICIENT_PRIVILEGE = "42501";

type Role = "anon" | "authenticated" | "service_role";

async function freshSupabaseLike(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase's broad defaults, so the migration's REVOKEs are really tested.
    alter default privileges in schema public
      grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public
      grant all on sequences to anon, authenticated, service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users (
      id uuid primary key,
      email text,
      created_at timestamptz not null default now(),
      last_sign_in_at timestamptz
    );
    create table auth.sessions (id uuid primary key, user_id uuid not null, not_after timestamptz);
    create or replace function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid
    $$;
    create or replace function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    grant execute on all functions in schema auth to anon, authenticated, service_role;
    insert into auth.users (id, email) values
      ('${ADMIN}', 'admin@example.com'),
      ('${USER_A}', 'a@example.com'),
      ('${USER_B}', 'b@example.com');
    -- Stand-ins for tables this migration must never touch.
    create table public.profiles (id uuid primary key, email text, selected_faction text);
    create table public.interest_signups (id uuid primary key default gen_random_uuid(), email text not null);
    insert into public.profiles values ('${USER_A}', 'a@example.com', 'Monk');
    insert into public.interest_signups (email) values ('fan@example.com');
  `);
  return db;
}

async function asRole(
  db: PGlite,
  role: Role,
  claims?: { sub?: string; aal?: string; session_id?: string },
): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    claims === undefined ? "" : JSON.stringify(claims),
  ]);
  await db.exec(`set role ${role};`);
}

async function attempt(db: PGlite, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.query(sql, params);
    return "";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
}

async function scalar<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const r = await db.query<{ v: T }>(sql, params);
  return r.rows[0]?.v as T;
}

/** Superuser seed helper (bypasses RLS). */
async function seed(db: PGlite, sql: string): Promise<void> {
  await db.exec("reset role;");
  await db.query("select set_config('request.jwt.claims', '', false)");
  await db.exec(sql);
}

async function withMigration(): Promise<PGlite> {
  const db = await freshSupabaseLike();
  await db.exec(MIGRATION);
  await db.exec(ADMIN_UNLOCK);
  await seed(db, `insert into public.app_admins (user_id) values ('${ADMIN}');
                  insert into auth.sessions (id, user_id) values ('${ADMIN_SESSION}', '${ADMIN}');
                  insert into public.admin_sessions (session_id, user_id, expires_at)
                  values ('${ADMIN_SESSION}', '${ADMIN}', now() + interval '8 hours');`);
  return db;
}

const adminClaims = { sub: ADMIN, aal: "aal1", session_id: ADMIN_SESSION };

/** Creates media + a chapter; returns ids. Runs as superuser. */
async function seedChapter(
  db: PGlite,
  opts: { slug: string; number: number; status: string; publishAt: string | null; access?: string; announce?: boolean; pages?: number },
): Promise<{ chapterId: string; coverId: string; pageAssetIds: string[] }> {
  await db.exec("reset role;");
  const cover = await db.query<{ id: string }>(
    `insert into public.media_assets (kind, r2_key, content_type, bytes)
     values ('cover', 'cover/' || gen_random_uuid(), 'image/webp', 100) returning id`,
  );
  const coverId = cover.rows[0]!.id;
  const ch = await db.query<{ id: string }>(
    `insert into public.manga_chapters
       (series_id, number, slug, title, status, publish_at, access_level, announce, cover_asset_id)
     values ((select id from public.manga_series where slug = 'euphoria'), $1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [opts.number, opts.slug, `Chapter ${opts.number}`, opts.status, opts.publishAt,
     opts.access ?? "premium", opts.announce ?? true, coverId],
  );
  const chapterId = ch.rows[0]!.id;
  const pageAssetIds: string[] = [];
  for (let i = 1; i <= (opts.pages ?? 0); i++) {
    const a = await db.query<{ id: string }>(
      `insert into public.media_assets (kind, r2_key, content_type, bytes, width, height)
       values ('page', 'page/' || gen_random_uuid(), 'image/webp', 100, 1600, 2400) returning id`,
    );
    pageAssetIds.push(a.rows[0]!.id);
    await db.query(
      `insert into public.manga_chapter_pages (chapter_id, position, asset_id) values ($1, $2, $3)`,
      [chapterId, i, a.rows[0]!.id],
    );
  }
  return { chapterId, coverId, pageAssetIds };
}

describe("migration — apply, rerun, and preservation", () => {
  it("applies cleanly and is safely rerunnable", async () => {
    const db = await freshSupabaseLike();
    await expect(db.exec(MIGRATION)).resolves.toBeDefined();
    await expect(db.exec(MIGRATION)).resolves.toBeDefined();
    const n = await scalar<number>(db, "select count(*)::int v from public.manga_series where slug='euphoria'");
    expect(n).toBe(1);
  });

  it("never references protected beta tables or the Founder List", () => {
    const protectedNames = [
      "profiles", "match_history", "owned_cards", "reward_events",
      "active_decks", "feedback_reports", "interest_signups",
    ];
    for (const name of protectedNames) {
      expect(MIGRATION).not.toMatch(new RegExp(`public\\.${name}\\b`));
    }
  });

  it("leaves existing profiles and interest_signups rows and privileges untouched", async () => {
    const db = await freshSupabaseLike();
    const before = await db.query(
      `select table_name, grantee, privilege_type from information_schema.role_table_grants
        where table_schema='public' and table_name in ('profiles','interest_signups') order by 1,2,3`,
    );
    await db.exec(MIGRATION);
    const after = await db.query(
      `select table_name, grantee, privilege_type from information_schema.role_table_grants
        where table_schema='public' and table_name in ('profiles','interest_signups') order by 1,2,3`,
    );
    expect(after.rows).toEqual(before.rows);
    expect(await scalar<number>(db, "select count(*)::int v from public.profiles")).toBe(1);
    expect(await scalar<number>(db, "select count(*)::int v from public.interest_signups")).toBe(1);
  });

  it("re-running does not overwrite an administrator's settings edits", async () => {
    const db = await withMigration();
    await seed(db, `update public.site_settings set value = '"Custom message"' where key = 'mission_message'`);
    await db.exec(MIGRATION);
    expect(await scalar<string>(db, "select value #>> '{}' v from public.site_settings where key='mission_message'"))
      .toBe("Custom message");
  });
});

describe("administrator role", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  it("cannot be read or self-granted by clients", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await asRole(db, role, role === "anon" ? undefined : { sub: USER_A, aal: "aal2" });
      expect(await attempt(db, "select * from public.app_admins")).toBe(INSUFFICIENT_PRIVILEGE);
      expect(await attempt(db, `insert into public.app_admins (user_id) values ('${USER_A}')`))
        .toBe(INSUFFICIENT_PRIVILEGE);
    }
  });

  it("requires a session unlocked by the PIN and an emailed code; an authenticator-app session (aal2) alone isn't one", async () => {
    await asRole(db, "authenticated", { sub: ADMIN, aal: "aal1" });
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(false);
    await asRole(db, "authenticated", { sub: ADMIN, aal: "aal2" });
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(false);
    await asRole(db, "authenticated", adminClaims);
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(true);
  });

  it("MFA can't be switched off for an admin, even by the database owner", async () => {
    expect(await attempt(db, `update public.app_admins set mfa_required = false where user_id = '${ADMIN}'`))
      .toBe("23514");
    await asRole(db, "authenticated", { sub: ADMIN, aal: "aal1" });
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(false);
  });

  it("ordinary users and anon are never admin", async () => {
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(false);
    await asRole(db, "anon");
    expect(await scalar<boolean>(db, "select public.is_admin() v")).toBe(false);
  });

  it("my_admin_status reports only the caller's own status", async () => {
    await asRole(db, "authenticated", { sub: ADMIN, aal: "aal1" });
    const s = await scalar<Record<string, unknown>>(db, "select public.my_admin_status() v");
    expect(s).toMatchObject({ is_admin_account: true, mfa_required: true, pin_set: false, is_admin: false });
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await scalar<Record<string, unknown>>(db, "select public.my_admin_status() v"))
      .toMatchObject({ is_admin_account: false, is_admin: false });
  });
});

describe("reader accounts + email verification", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  it("a user can create and edit only their own preferences", async () => {
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "insert into public.reader_accounts (display_name) values ('Ash')")).toBe("");
    expect(await attempt(db, "update public.reader_accounts set view_mode='vertical'")).toBe("");
    expect(await attempt(db, `insert into public.reader_accounts (user_id) values ('${USER_B}')`))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: USER_B });
    expect((await db.query("select * from public.reader_accounts")).rows).toHaveLength(0);
  });

  it("a user cannot mark their own email as verified", async () => {
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "insert into public.reader_accounts (email_verified_at) values (now())"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await db.query("insert into public.reader_accounts (display_name) values ('Ash')");
    expect(await attempt(db, "update public.reader_accounts set email_verified_at = now()"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "update public.reader_accounts set verified_email = 'x@example.com'"))
      .toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("tokens are unreachable by clients; consumption is service-only, single-use, and expiring", async () => {
    const good = "a".repeat(64);
    const expired = "b".repeat(64);
    await seed(db, `
      insert into public.email_verification_tokens (token_hash, user_id, email, expires_at) values
        ('${good}', '${USER_A}', 'A@Example.com', now() + interval '1 day'),
        ('${expired}', '${USER_A}', 'a@example.com', now() - interval '1 minute');
    `);
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "select * from public.email_verification_tokens")).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, `select public.consume_email_verification('${good}', '${USER_A}')`)).toBe(INSUFFICIENT_PRIVILEGE);

    await asRole(db, "service_role");
    // Another account (e.g. the real owner of the address, clicking a link an
    // impostor requested) can't spend it, and the token survives for its owner.
    expect(await scalar(db, `select public.consume_email_verification('${good}', '${USER_B}') v`))
      .toMatchObject({ ok: false, reason: "wrong_account" });
    expect(await scalar(db, `select public.consume_email_verification('${good}', null) v`))
      .toMatchObject({ ok: false, reason: "wrong_account" });
    expect(await scalar(db, `select public.consume_email_verification('${good}', '${USER_A}') v`))
      .toMatchObject({ ok: true, email: "a@example.com" });
    expect(await scalar(db, `select public.consume_email_verification('${good}', '${USER_A}') v`))
      .toMatchObject({ ok: false });
    expect(await scalar(db, `select public.consume_email_verification('${expired}', '${USER_A}') v`))
      .toMatchObject({ ok: false });
    const row = await db.query<{ verified_email: string; email_verified_at: string | null }>(
      `select verified_email, email_verified_at from public.reader_accounts where user_id='${USER_A}'`,
    );
    expect(row.rows[0]?.verified_email).toBe("a@example.com");
    expect(row.rows[0]?.email_verified_at).not.toBeNull();
  });
});

describe("billing mirror + entitlement", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  const sub = (id: string, user: string, status: string, periodEnd: string, livemode = false) => `
    insert into public.subscriptions
      (stripe_subscription_id, user_id, stripe_customer_id, livemode, status, current_period_end,
       unit_amount, currency, billing_interval, interval_count, stripe_created_at)
    values ('${id}', '${user}', 'cus_${user.slice(0, 4)}', ${livemode}, '${status}', ${periodEnd},
            499, 'usd', 'month', 1, now())`;

  const entitled = (user: string, live = false, grace = 7) =>
    scalar<boolean>(db, `select public.has_premium_access('${user}', ${live}, ${grace}) v`);

  it("clients cannot write subscriptions or ask about anyone's entitlement", async () => {
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, sub("sub_x", USER_A, "active", "now() + interval '30 days'")))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, `select public.has_premium_access('${USER_A}', false, 7)`))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "insert into public.stripe_events (event_id, type, livemode) values ('evt_1','x',false)"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "select public.stripe_event_begin('evt_1','x',false,now())"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "anon");
    expect(await attempt(db, "select * from public.subscriptions")).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("users can read only their own subscription rows", async () => {
    await seed(db, sub("sub_a", USER_A, "active", "now() + interval '30 days'"));
    await seed(db, sub("sub_b", USER_B, "active", "now() + interval '30 days'"));
    await asRole(db, "authenticated", { sub: USER_A });
    const rows = await db.query<{ stripe_subscription_id: string }>("select stripe_subscription_id from public.subscriptions");
    expect(rows.rows.map((r) => r.stripe_subscription_id)).toEqual(["sub_a"]);
  });

  it("entitlement follows status, period, grace window and mode", async () => {
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(false);

    await seed(db, sub("sub_a", USER_A, "active", "now() + interval '30 days'"));
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(true);
    expect(await entitled(USER_A, true)).toBe(false); // test-mode row never unlocks live

    await seed(db, `update public.subscriptions set status='past_due', current_period_end = now() - interval '3 days'`);
    await asRole(db, "service_role");
    expect(await entitled(USER_A, false, 7)).toBe(true);  // inside grace
    expect(await entitled(USER_A, false, 2)).toBe(false); // grace exhausted

    await seed(db, `update public.subscriptions set status='active', current_period_end = now() - interval '30 days'`);
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(false); // stale "active" (missed webhook) fails closed

    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) {
      await seed(db, `update public.subscriptions set status='${status}', current_period_end = now() + interval '10 days'`);
      await asRole(db, "service_role");
      expect(await entitled(USER_A)).toBe(false);
    }
  });

  it("complimentary grants unlock access until ended or revoked; only admins manage them", async () => {
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, `insert into public.access_grants (user_id, reason) values ('${USER_A}', 'self')`))
      .toBe(INSUFFICIENT_PRIVILEGE);

    await asRole(db, "authenticated", adminClaims);
    expect(await attempt(db, `insert into public.access_grants (user_id, reason) values ('${USER_A}', 'press')`)).toBe("");
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(true);

    await asRole(db, "authenticated", adminClaims);
    await db.query("update public.access_grants set revoked_at = now()");
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(false);

    await seed(db, `insert into public.access_grants (user_id, reason, starts_at, ends_at)
                    values ('${USER_B}', 'expired', now() - interval '2 days', now() - interval '1 day')`);
    await asRole(db, "service_role");
    expect(await entitled(USER_B)).toBe(false);
  });

  it("the webhook ledger processes each event once, and retries failures", async () => {
    await asRole(db, "service_role");
    const begin = () => scalar<boolean>(db, "select public.stripe_event_begin('evt_1','customer.subscription.updated',false,now()) v");
    expect(await begin()).toBe(true);
    await db.query("select public.stripe_event_finish('evt_1', 'boom')");
    expect(await begin()).toBe(true); // failed earlier → retry allowed
    await db.query("select public.stripe_event_finish('evt_1', null)");
    expect(await begin()).toBe(false); // processed → duplicate ignored
    expect(await scalar<number>(db, "select attempts v from public.stripe_events where event_id='evt_1'")).toBe(3);
  });
});

describe("premium outside Stripe: grants, gifts, founding members, Substack migration", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  const entitled = (user: string) => scalar<boolean>(db, `select public.has_premium_access('${user}', false, 7) v`);
  const verify = async (user: string, email: string) => {
    const hash = (user.replace(/-/g, "") + "0".repeat(64)).slice(0, 64);
    await seed(db, `insert into public.email_verification_tokens (token_hash, user_id, email, expires_at)
                    values ('${hash}', '${user}', '${email}', now() + interval '1 day')`);
    await asRole(db, "service_role");
    return scalar<{ ok: boolean }>(db, `select public.consume_email_verification('${hash}', '${user}') v`);
  };

  it("an email grant waits, unlocking nothing, until an account verifies that address", async () => {
    await asRole(db, "authenticated", adminClaims);
    const g = await scalar<{ user_id: string | null; email: string; kind: string }>(db,
      `select to_jsonb(public.admin_grant_access(' A@Example.com ', 'gift', 'Gift from a friend',
                                                  now() + interval '1 year')) v`);
    expect(g).toMatchObject({ user_id: null, email: "a@example.com", kind: "gift" });
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(false);

    // Merely having that sign-up email isn't enough: B verifies a different address.
    expect(await verify(USER_B, "b@example.com")).toMatchObject({ ok: true });
    expect(await entitled(USER_B)).toBe(false);

    expect(await verify(USER_A, "a@example.com")).toMatchObject({ ok: true });
    expect(await entitled(USER_A)).toBe(true);
    const claimed = await db.query<{ user_id: string; claimed_at: string | null }>(
      "select user_id, claimed_at from public.access_grants");
    expect(claimed.rows[0]).toMatchObject({ user_id: USER_A });
    expect(claimed.rows[0]?.claimed_at).not.toBeNull();
  });

  it("an email grant for an already-verified reader is theirs at once", async () => {
    await verify(USER_A, "a@example.com");
    await asRole(db, "authenticated", adminClaims);
    const g = await scalar<{ user_id: string | null }>(db,
      `select to_jsonb(public.admin_grant_access('a@example.com', 'founding_member', 'Kickstarter backer #1')) v`);
    expect(g.user_id).toBe(USER_A);
    await asRole(db, "service_role");
    expect(await entitled(USER_A)).toBe(true);
    expect(await db.query("select * from public.active_access_grant($1)", [USER_A]).then((r) => r.rows))
      .toEqual([{ kind: "founding_member", ends_at: null }]);
  });

  it("only MFA-verified admins can grant or import, and kinds are fixed", async () => {
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "select public.admin_grant_access('a@example.com', 'gift', 'x')")).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, `select public.admin_import_grants('substack_migration', 'x', '[]'::jsonb)`))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, `select * from public.active_access_grant('${USER_A}')`)).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "select public.verified_user_for_email('a@example.com')")).toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: ADMIN, aal: "aal1" });
    expect(await attempt(db, "select public.admin_grant_access('a@example.com', 'gift', 'x')")).toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", adminClaims);
    expect(await attempt(db, "select public.admin_grant_access('a@example.com', 'lifetime_vip', 'x')")).toBe("23514");
    expect(await attempt(db, "select public.admin_grant_access('not-an-email', 'gift', 'x')")).toBe("22023");
  });

  it("imports a Substack list idempotently and reports bad rows instead of failing", async () => {
    await verify(USER_B, "b@example.com");
    const rows = JSON.stringify([
      { email: "a@example.com", ends_at: "2099-03-01T00:00:00Z", reference: "sub-1" },
      { email: "B@example.com", ends_at: "2099-04-01T00:00:00Z" },
      { email: "nobody", ends_at: "2099-01-01" },
      { email: "c@example.com", ends_at: "yesterday-ish" },
      { email: "d@example.com", ends_at: "2000-01-01" },
    ]);
    await asRole(db, "authenticated", adminClaims);
    const first = await scalar<Record<string, unknown>>(db,
      "select public.admin_import_grants('substack_migration', 'Paid on Substack', $1::jsonb) v", [rows]);
    expect(first).toMatchObject({ created: 2, updated: 0, linked: 1 });
    expect((first.problems as Array<{ row: number }>).map((p) => p.row)).toEqual([3, 4, 5]);

    // Re-importing a newer export extends the end dates instead of duplicating.
    const later = JSON.stringify([{ email: "a@example.com", ends_at: "2099-06-01T00:00:00Z", reference: "sub-1" }]);
    const second = await scalar<Record<string, unknown>>(db,
      "select public.admin_import_grants('substack_migration', 'Paid on Substack', $1::jsonb) v", [later]);
    expect(second).toMatchObject({ created: 0, updated: 1 });
    expect(await scalar<number>(db, "select count(*)::int v from public.access_grants")).toBe(2);

    // A revoked grant is not silently restored by a later import.
    await db.query("update public.access_grants set revoked_at = now() where reference = 'sub-1'");
    const third = await scalar<Record<string, unknown>>(db,
      "select public.admin_import_grants('substack_migration', 'Paid on Substack', $1::jsonb) v", [later]);
    expect(third).toMatchObject({ created: 0, updated: 0, problems: [{ row: 1, error: "revoked earlier; not restored" }] });

    await asRole(db, "service_role");
    expect(await entitled(USER_B)).toBe(true);
    expect(await db.query("select kind, ends_at from public.active_access_grant($1)", [USER_B]).then((r) => r.rows[0]))
      .toMatchObject({ kind: "substack_migration" });
  });

  it("coverage reports the longest grant in force; expired, future and revoked ones don't count", async () => {
    await seed(db, `insert into public.access_grants (user_id, kind, reason, starts_at, ends_at) values
      ('${USER_A}', 'complimentary', 'old', now() - interval '2 days', now() - interval '1 day'),
      ('${USER_A}', 'gift', 'later', now() + interval '1 day', now() + interval '400 days'),
      ('${USER_A}', 'gift', 'short', now() - interval '1 day', now() + interval '10 days'),
      ('${USER_A}', 'complimentary', 'long', now() - interval '1 day', now() + interval '90 days')`);
    await asRole(db, "service_role");
    const cover = await db.query<{ kind: string; days: number }>(
      "select kind, round(extract(epoch from ends_at - now()) / 86400)::int days from public.active_access_grant($1)", [USER_A]);
    expect(cover.rows).toEqual([{ kind: "complimentary", days: 90 }]);
    await seed(db, "update public.access_grants set revoked_at = now() where reason = 'long'");
    await asRole(db, "service_role");
    expect((await db.query<{ kind: string }>("select kind from public.active_access_grant($1)", [USER_A])).rows)
      .toEqual([{ kind: "gift" }]);
    expect((await db.query("select * from public.active_access_grant($1)", [USER_B])).rows).toEqual([]);
  });
});

describe("catalogue visibility", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  it("the public sees only released chapters", async () => {
    await seedChapter(db, { slug: "released", number: 1, status: "published", publishAt: "2020-01-01" });
    await seedChapter(db, { slug: "scheduled", number: 2, status: "published", publishAt: "2999-01-01" });
    await seedChapter(db, { slug: "draft", number: 3, status: "draft", publishAt: null });
    await seedChapter(db, { slug: "archived", number: 4, status: "archived", publishAt: "2020-01-01" });

    for (const claims of [undefined, { sub: USER_A, aal: "aal2" }, { sub: ADMIN, aal: "aal1" }]) {
      await asRole(db, claims ? "authenticated" : "anon", claims);
      const rows = await db.query<{ slug: string }>("select slug from public.manga_chapters order by number");
      expect(rows.rows.map((r) => r.slug)).toEqual(["released"]);
    }
    await asRole(db, "authenticated", adminClaims);
    const all = await db.query<{ slug: string }>("select slug from public.manga_chapters order by number");
    expect(all.rows.map((r) => r.slug)).toEqual(["released", "scheduled", "draft", "archived"]);
  });

  it("upcoming teasers expose announced future chapters only, with no page data", async () => {
    await seedChapter(db, { slug: "soon", number: 5, status: "published", publishAt: "2999-01-01" });
    await seedChapter(db, { slug: "secret", number: 6, status: "published", publishAt: "2999-02-01", announce: false });
    await asRole(db, "anon");
    const rows = await db.query<Record<string, unknown>>("select * from public.manga_upcoming_chapters()");
    expect(rows.rows.map((r) => r["slug"])).toEqual(["soon"]);
    expect(Object.keys(rows.rows[0]!)).not.toContain("page_count");
  });

  it("page rows are never visible to anon or ordinary users", async () => {
    await seedChapter(db, { slug: "free", number: 1, status: "published", publishAt: "2020-01-01", access: "free", pages: 3 });
    await asRole(db, "anon");
    expect(await attempt(db, "select * from public.manga_chapter_pages")).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "select * from public.media_assets")).toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect((await db.query("select * from public.manga_chapter_pages")).rows).toHaveLength(0);
    expect((await db.query("select * from public.media_assets")).rows).toHaveLength(0);
  });

  it("only admins can create or change chapters; published chapters cannot be deleted", async () => {
    const { chapterId } = await seedChapter(db, { slug: "c1", number: 1, status: "published", publishAt: "2020-01-01" });
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect(await attempt(db,
      `insert into public.manga_chapters (series_id, number, slug, title)
       values ((select id from public.manga_series limit 1), 9, 'x', 'x')`)).toBe("42501");
    await db.query(`update public.manga_chapters set title = 'hacked' where id = '${chapterId}'`);
    await asRole(db, "authenticated", adminClaims);
    expect(await scalar<string>(db, `select title v from public.manga_chapters where id='${chapterId}'`)).toBe("Chapter 1");
    await db.query(`delete from public.manga_chapters where id = '${chapterId}'`);
    expect(await scalar<number>(db, "select count(*)::int v from public.manga_chapters")).toBe(1);
  });

  it("a chapter cannot be published without a publish time; new chapters default to premium", async () => {
    await asRole(db, "authenticated", adminClaims);
    expect(await attempt(db,
      `insert into public.manga_chapters (series_id, number, slug, title, status)
       values ((select id from public.manga_series limit 1), 1, 'x', 'x', 'published')`)).toBe("23514");
    await db.query(`insert into public.manga_chapters (series_id, number, slug, title)
                    values ((select id from public.manga_series limit 1), 1, 'y', 'y')`);
    expect(await scalar<string>(db, "select access_level v from public.manga_chapters where slug='y'")).toBe("premium");
  });

  it("a page image is never public, even when (mistakenly) used as a cover", async () => {
    const rel = await seedChapter(db, { slug: "one", number: 1, status: "published", publishAt: "2020-01-01", pages: 1 });
    await seed(db, `update public.manga_chapters set cover_asset_id = '${rel.pageAssetIds[0]}' where id = '${rel.chapterId}'`);
    await asRole(db, "service_role");
    expect(await scalar(db, `select public.media_public_asset('${rel.pageAssetIds[0]}') v`)).toBeNull();
    expect(await scalar(db, `select public.media_public_asset('${rel.coverId}') v`)).toBeNull(); // no longer used
    await seed(db, `update public.manga_chapters set cover_asset_id = '${rel.coverId}' where id = '${rel.chapterId}'`);
    await asRole(db, "service_role");
    expect(await scalar(db, `select public.media_public_asset('${rel.coverId}') v`)).not.toBeNull();
  });

  it("manifest source and public-asset lookups are service-only and respect release state", async () => {
    const rel = await seedChapter(db, { slug: "one", number: 1, status: "published", publishAt: "2020-01-01", pages: 2 });
    await seedChapter(db, { slug: "two", number: 2, status: "published", publishAt: "2020-02-01" });
    const draft = await seedChapter(db, { slug: "three", number: 3, status: "draft", publishAt: null });

    await asRole(db, "authenticated", adminClaims);
    expect(await attempt(db, "select public.manga_manifest_source('one')")).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, `select public.media_public_asset('${rel.coverId}')`)).toBe(INSUFFICIENT_PRIVILEGE);

    await asRole(db, "service_role");
    const m = await scalar<{ pages: Array<{ position: number }>; next: { slug: string } | null; prev: unknown }>(
      db, "select public.manga_manifest_source('one') v");
    expect(m.pages.map((p) => p.position)).toEqual([1, 2]);
    expect(m.next?.slug).toBe("two");
    expect(m.prev).toBeNull();
    const m2 = await scalar<{ next: unknown }>(db, "select public.manga_manifest_source('two') v");
    expect(m2.next).toBeNull(); // the draft is never offered as "next"
    expect(await scalar(db, "select public.manga_manifest_source('nope') v")).toBeNull();

    expect(await scalar(db, `select public.media_public_asset('${rel.coverId}') v`)).not.toBeNull();
    expect(await scalar(db, `select public.media_public_asset('${draft.coverId}') v`)).toBeNull();
    expect(await scalar(db, `select public.media_public_asset('${rel.pageAssetIds[0]}') v`)).toBeNull();
  });
});

describe("admin page operations", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  async function newAssets(n: number): Promise<string[]> {
    await db.exec("reset role;");
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const r = await db.query<{ id: string }>(
        `insert into public.media_assets (kind, r2_key, content_type, bytes)
         values ('page', 'page/' || gen_random_uuid(), 'image/webp', 100) returning id`);
      ids.push(r.rows[0]!.id);
    }
    return ids;
  }

  const positions = async (chapterId: string) =>
    (await db.query<{ asset_id: string }>(
      `select asset_id from public.manga_chapter_pages where chapter_id = $1 order by position`, [chapterId],
    )).rows.map((r) => r.asset_id);

  it("append, reorder and delete keep positions contiguous and page_count accurate", async () => {
    const { chapterId } = await seedChapter(db, { slug: "c", number: 1, status: "draft", publishAt: null });
    const assets = await newAssets(4);
    await asRole(db, "authenticated", adminClaims);
    await db.query("select * from public.manga_append_pages($1, $2::uuid[])", [chapterId, assets.slice(0, 3)]);
    await db.query("select * from public.manga_append_pages($1, $2::uuid[], $3::boolean[])", [chapterId, [assets[3]], [true]]);
    expect(await positions(chapterId)).toEqual(assets);
    expect(await scalar<number>(db, `select page_count v from public.manga_chapters where id='${chapterId}'`)).toBe(4);

    const ids = (await db.query<{ id: string }>(
      `select id from public.manga_chapter_pages where chapter_id=$1 order by position`, [chapterId])).rows.map((r) => r.id);
    await db.query("select public.manga_reorder_pages($1, $2::uuid[])", [chapterId, [ids[3], ids[0], ids[1], ids[2]]]);
    expect(await positions(chapterId)).toEqual([assets[3], assets[0], assets[1], assets[2]]);

    expect(await attempt(db, "select public.manga_reorder_pages($1, $2::uuid[])", [chapterId, [ids[0], ids[1]]]))
      .toBe("22023");

    await db.query("select public.manga_delete_page($1)", [ids[0]]);
    expect(await positions(chapterId)).toEqual([assets[3], assets[1], assets[2]]);
    const pos = (await db.query<{ position: number }>(
      `select position from public.manga_chapter_pages where chapter_id=$1 order by position`, [chapterId])).rows;
    expect(pos.map((p) => p.position)).toEqual([1, 2, 3]);
    expect(await scalar<number>(db, `select page_count v from public.manga_chapters where id='${chapterId}'`)).toBe(3);
  });

  it("non-admins cannot run page operations", async () => {
    const { chapterId } = await seedChapter(db, { slug: "c", number: 1, status: "draft", publishAt: null });
    const assets = await newAssets(1);
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect(await attempt(db, "select * from public.manga_append_pages($1, $2::uuid[])", [chapterId, assets]))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "anon");
    expect(await attempt(db, "select public.manga_reorder_pages($1, $2::uuid[])", [chapterId, []]))
      .toBe(INSUFFICIENT_PRIVILEGE);
  });
});

describe("reader activity, settings, roadmap, analytics, reporting", () => {
  let db: PGlite;
  beforeEach(async () => { db = await withMigration(); });

  it("progress and bookmarks are strictly per-user", async () => {
    const { chapterId } = await seedChapter(db, { slug: "c", number: 1, status: "published", publishAt: "2020-01-01" });
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "insert into public.manga_reading_progress (chapter_id, last_page) values ($1, 4)", [chapterId])).toBe("");
    expect(await attempt(db, "insert into public.manga_bookmarks (chapter_id, page) values ($1, 4)", [chapterId])).toBe("");
    expect(await attempt(db,
      `insert into public.manga_reading_progress (user_id, chapter_id) values ('${USER_B}', $1)`, [chapterId]))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: USER_B });
    expect((await db.query("select * from public.manga_reading_progress")).rows).toHaveLength(0);
    expect((await db.query("select * from public.manga_bookmarks")).rows).toHaveLength(0);
    await asRole(db, "anon");
    expect(await attempt(db, "select * from public.manga_bookmarks")).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("settings: public keys readable, private keys hidden, only admins write", async () => {
    await seed(db, `insert into public.site_settings (key, value, is_public) values ('internal_note', '"x"', false)`);
    await asRole(db, "anon");
    const keys = (await db.query<{ key: string }>("select key from public.site_settings")).rows.map((r) => r.key);
    expect(keys).toContain("mission_message");
    expect(keys).toContain("premium_enabled");
    expect(keys).not.toContain("internal_note");
    expect(await attempt(db, "update public.site_settings set value='true' where key='premium_enabled'"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    await db.query("update public.site_settings set value='true' where key='premium_enabled'");
    expect(await scalar<boolean>(db, "select (value)::boolean v from public.site_settings where key='premium_enabled'"))
      .toBe(false);
    await asRole(db, "authenticated", adminClaims);
    await db.query("update public.site_settings set value='true' where key='premium_enabled'");
    expect(await scalar<boolean>(db, "select (value)::boolean v from public.site_settings where key='premium_enabled'"))
      .toBe(true);
  });

  it("premium checkout ships switched OFF", async () => {
    expect(await scalar<boolean>(db, "select (value)::boolean v from public.site_settings where key='premium_enabled'"))
      .toBe(false);
  });

  it("unpublished roadmap items are hidden from the public", async () => {
    await seed(db, `insert into public.roadmap_items (category, title, published) values
                      ('artist_hiring', 'Hire a colorist', true), ('funding_milestone', 'Draft', false)`);
    await asRole(db, "anon");
    expect((await db.query<{ title: string }>("select title from public.roadmap_items")).rows.map((r) => r.title))
      .toEqual(["Hire a colorist"]);
  });

  it("analytics events are write-protected from clients and admin-readable", async () => {
    await asRole(db, "anon");
    expect(await attempt(db, "insert into public.analytics_events (event) values ('chapter_open')"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", { sub: USER_A });
    expect(await attempt(db, "insert into public.analytics_events (event) values ('chapter_open')"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await seed(db, "insert into public.analytics_events (event, visitor_id) values ('chapter_open', gen_random_uuid())");
    await asRole(db, "authenticated", { sub: USER_A });
    expect((await db.query("select * from public.analytics_events")).rows).toHaveLength(0);
    await asRole(db, "authenticated", adminClaims);
    expect((await db.query("select * from public.analytics_events")).rows).toHaveLength(1);
  });

  it("reporting and subscriber search are admin-only", async () => {
    await seed(db, `
      insert into public.subscriptions (stripe_subscription_id, user_id, stripe_customer_id, livemode, status,
        current_period_end, unit_amount, currency, billing_interval, interval_count, stripe_created_at)
      values ('sub_a', '${USER_A}', 'cus_a', false, 'active', now() + interval '20 days', 499, 'usd', 'month', 1, now());
      insert into public.billing_invoices (stripe_invoice_id, user_id, stripe_customer_id, livemode, currency, amount_paid, paid_at)
      values ('in_1', '${USER_A}', 'cus_a', false, 'usd', 499, now());`);
    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect(await attempt(db, "select public.admin_metrics(false, now() - interval '30 days', now() + interval '1 day')"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    expect(await attempt(db, "select * from public.admin_find_users('', false)")).toBe(INSUFFICIENT_PRIVILEGE);

    await asRole(db, "authenticated", adminClaims);
    const m = await scalar<Record<string, unknown>>(db,
      "select public.admin_metrics(false, now() - interval '30 days', now() + interval '1 day') v");
    expect(m).toMatchObject({ registered_users: 3, active_subscribers: 1, mrr: { usd: 499 }, collected: { usd: 499 } });
    const live = await scalar<Record<string, unknown>>(db,
      "select public.admin_metrics(true, now() - interval '30 days', now() + interval '1 day') v");
    expect(live).toMatchObject({ active_subscribers: 0, mrr: {} });

    const found = await db.query<{ email: string; subscription_status: string }>(
      "select * from public.admin_find_users('a@ex', false)");
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0]).toMatchObject({ email: "a@example.com", subscription_status: "active" });
  });

  it("metrics: funnel and channels credit conversions to the reader's first-touch source", async () => {
    const V1 = "a1111111-1111-4111-8111-111111111111"; // Substack visitor who later subscribes as USER_A
    const V2 = "a2222222-2222-4222-8222-222222222222"; // WEBTOON visitor (then Google), never signs in
    const V3 = "a3333333-3333-4333-8333-333333333333"; // direct visitor
    await seed(db, `
      insert into public.analytics_events (occurred_at, event, visitor_id, user_id, referrer_host, utm_source, country) values
        (now() - interval '3 days', 'chapter_open', '${V1}', null, 'euphoria.substack.com', null, 'GB'),
        (now() - interval '2 days', 'paywall_view', '${V1}', null, null, null, 'GB'),
        (now() - interval '2 days', 'signup', '${V1}', '${USER_A}', null, null, 'GB'),
        (now() - interval '1 day', 'checkout_start', null, '${USER_A}', null, null, 'GB'),
        (now() - interval '1 day', 'subscribe_success', null, '${USER_A}', null, null, null),
        (now() - interval '2 days', 'chapter_open', '${V2}', null, null, 'webtoon', 'US'),
        (now() - interval '1 day', 'chapter_open', '${V2}', null, 'www.google.com', null, 'US'),
        (now() - interval '1 day', 'chapter_open', '${V3}', null, null, null, 'US'),
        (now() - interval '1 day', 'chapter_complete', '${V3}', null, null, null, 'US');
      insert into public.subscriptions (stripe_subscription_id, user_id, stripe_customer_id, livemode, status,
        unit_amount, currency, billing_interval, interval_count, stripe_created_at, ended_at)
      values ('sub_y', '${USER_A}', 'cus_a', false, 'active', 4999, 'usd', 'year', 1, now() - interval '40 days', null),
             ('sub_old', '${USER_B}', 'cus_b', false, 'canceled', 499, 'usd', 'month', 1, now() - interval '60 days',
              now() - interval '5 days');
      insert into public.billing_invoices (stripe_invoice_id, user_id, stripe_customer_id, livemode, currency,
        amount_paid, tax, paid_at, billing_country, review_reason)
      values ('in_y', '${USER_A}', 'cus_a', false, 'usd', 5449, 450, now() - interval '1 day', 'BR', 'billing_country_not_offered');
      insert into public.billing_refunds (stripe_refund_id, livemode, amount, currency, status, stripe_created_at)
      values ('re_1', false, 1000, 'usd', 'succeeded', now());
      insert into public.stripe_events (event_id, type, livemode, stripe_created_at)
      values ('evt_f1', 'invoice.payment_failed', false, now() - interval '2 days'),
             ('evt_f2', 'invoice.payment_failed', true, now() - interval '2 days');`);

    await asRole(db, "authenticated", { sub: USER_A, aal: "aal2" });
    expect(await attempt(db, "select * from public.manga_attributed_events(now() - interval '30 days', now())"))
      .toBe(INSUFFICIENT_PRIVILEGE);
    await asRole(db, "authenticated", adminClaims);
    // Internal helper: not callable directly even by an admin; admin_metrics uses it.
    expect(await attempt(db, "select * from public.manga_attributed_events(now() - interval '30 days', now())"))
      .toBe(INSUFFICIENT_PRIVILEGE);

    const m = await scalar<Record<string, any>>(db,
      "select public.admin_metrics(false, now() - interval '30 days', now() + interval '1 day') v");
    expect(m.funnel).toEqual({ readers: 3, paywall_viewers: 1, signups: 1, checkout_starters: 1, new_subscribers: 1 });
    const byChannel = Object.fromEntries((m.channels as Array<Record<string, unknown>>).map((c) => [c.channel, c]));
    expect(byChannel).toMatchObject({
      Substack: { readers: 1, signups: 1, checkout_starters: 1, new_subscribers: 1 },
      WEBTOON: { readers: 1, new_subscribers: 0 },
      Direct: { readers: 1, new_subscribers: 0 },
    });
    expect(Object.keys(byChannel).sort()).toEqual(["Direct", "Substack", "WEBTOON"]);
    expect(m).toMatchObject({
      active_at_start: 2,
      ended_subscriptions: 1,
      active_by_interval: { year: 1 },
      mrr_by_interval: { year: { usd: 417 } }, // 4999 / 12, rounded
      failed_payments: 1,
      revenue: { gross: { usd: 5449 }, tax: { usd: 450 }, refunds: { usd: 1000 } },
      billing_countries: [{ country: "BR", payers: 1, invoices: 1 }],
      invoices_to_review: [{ stripe_invoice_id: "in_y", billing_country: "BR", review_reason: "billing_country_not_offered" }],
    });
    expect(m.reader_countries).toEqual([
      { country: "US", readers: 2, checkout_starts: 0 },
      { country: "GB", readers: 1, checkout_starts: 1 },
      { country: "??", readers: 0, checkout_starts: 0 },
    ]);
  });

  it("premium_countries is seeded to the Stripe-taxed default and hidden from the public", async () => {
    await asRole(db, "anon");
    expect((await db.query("select * from public.site_settings where key = 'premium_countries'")).rows).toHaveLength(0);
    await asRole(db, "authenticated", adminClaims);
    expect(await scalar(db, "select value v from public.site_settings where key = 'premium_countries'"))
      .toEqual({ mode: "stripe_tax" });
    await seed(db, "select 1"); // back to the superuser: only the CHECK constraint can refuse
    expect(await attempt(db,
      "insert into public.billing_invoices (stripe_invoice_id, stripe_customer_id, livemode, currency, billing_country) values ('in_bad', 'cus', false, 'usd', 'usa')"))
      .toBe("23514"); // check_violation, as superuser
  });
});
