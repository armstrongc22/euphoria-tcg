-- ════════════════════════════════════════════════════════════════════════════
-- PROPOSED, NOT APPLIED. The long-term replacement for the manga Worker's
-- service key (docs/security-roadmap.md, SR-2 option d). Not a migration, and it
-- is only half of the change: the Worker must also move from the Data API
-- (PostgREST over HTTPS) to SQL over Cloudflare Hyperdrive. Staging first.
--
-- Why a role and not a key: every Supabase secret key resolves to
-- service_role, which reaches every table. A Postgres role is fenced by table
-- privileges, so manga_worker can reach only the manga objects the Worker
-- actually uses. It can't read or change a single TCG row, and it gets nothing
-- the next migration creates unless a grant names it.
--
-- The grants below are exactly the Worker's allow-list (apps/edge/src/db.ts,
-- WORKER_TABLES and WORKER_RPCS). packages/core/test/server-permissions.test.ts
-- keeps them equal, and proves the fence on Postgres.
--
-- BYPASSRLS: the Worker writes billing and account rows for any reader, as the
-- service key does now. The fence is the grants, which BYPASSRLS doesn't lift.
--
-- No credential is ever in git. At cut-over the owner runs this in the SQL
-- editor, with a password generated there and stored only as the Hyperdrive
-- configuration:
--   alter role manga_worker with login password '<generated>';
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'manga_worker') then
    create role manga_worker nologin bypassrls;
  end if;
end
$$;

revoke all on all tables in schema public from manga_worker;
revoke all on all functions in schema public from manga_worker;
grant usage on schema public to manga_worker;

grant select, insert, update, delete
  on table public.analytics_events, public.billing_customers, public.billing_disputes, public.billing_invoices,
           public.billing_refunds, public.email_verification_tokens, public.media_assets, public.reader_accounts,
           public.site_settings, public.subscriptions
  to manga_worker;

-- analytics_events.id is an identity column.
grant usage on sequence public.analytics_events_id_seq to manga_worker;

grant execute
  on function public.active_access_grant(uuid), public.consume_email_verification(text, uuid),
              public.has_premium_access(uuid, boolean, integer), public.is_admin(),
              public.manga_manifest_source(text), public.media_public_asset(uuid),
              public.stripe_event_begin(text, text, boolean, timestamptz), public.stripe_event_finish(text, text),
              -- The admin unlock steps (20261205130000_admin_unlock.sql).
              public.admin_unlock_start(uuid, uuid, text, text), public.admin_setup_start(uuid, uuid, text),
              public.admin_code_redeem(uuid, uuid, text, text, text), public.admin_pin_change(uuid, uuid, text, text),
              public.admin_session_end(uuid, uuid)
  to manga_worker;

commit;
