-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for supabase/migrations/20261126170000_manga_platform.sql
--
-- NOT a migration. This folder is never read by `supabase db push` or CI.
-- Run it by hand (SQL editor or psql) ONLY as a last resort, after the
-- non-destructive rollback steps in JANUARY_LAUNCH_CHECKLIST.md §13 (kill
-- switch, UI flag off, Worker rollback) have been tried. Those leave these
-- tables in place, which is harmless: nothing in the beta, the Founder List or
-- the shop reads them.
--
-- What it does: drops ONLY the objects that migration created — manga
-- catalogue, pages metadata, reader accounts/progress/bookmarks, billing
-- mirrors, analytics, settings, roadmap, admin grants. It permanently deletes
-- their data. Stripe stays the source of truth for payments, and R2 image
-- objects are NOT deleted.
--
-- It never touches profiles, match_history, owned_cards, reward_events,
-- active_decks, feedback_reports, interest_signups or auth.*.
--
-- Safety: refuses to run unless you first execute, in the same session:
--   set euphoria.confirm_manga_rollback = 'yes';
-- Everything happens in one transaction, and tables are dropped WITHOUT
-- CASCADE: if anything unexpected depends on them, it fails and changes nothing.
-- After a rollback, remove 20261126170000 from the remote migration history
-- (supabase migration repair --status reverted 20261126170000) before the
-- migration can be re-applied.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_manga_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back the manga platform: run  set euphoria.confirm_manga_rollback = ''yes'';  first';
  end if;
end
$$;

-- Callable functions first: some return these tables' row types, so the
-- tables cannot be dropped while they exist.
drop function if exists public.admin_find_users(text, boolean);
drop function if exists public.admin_metrics(boolean, timestamptz, timestamptz);
drop function if exists public.manga_attributed_events(timestamptz, timestamptz);
drop function if exists public.media_public_asset(uuid);
drop function if exists public.manga_manifest_source(text);
drop function if exists public.manga_upcoming_chapters();
drop function if exists public.manga_delete_page(uuid);
drop function if exists public.manga_reorder_pages(uuid, uuid[]);
drop function if exists public.manga_append_pages(uuid, uuid[], boolean[]);
drop function if exists public.admin_import_grants(text, text, jsonb);
drop function if exists public.admin_grant_access(text, text, text, timestamptz, text);
drop function if exists public.verified_user_for_email(text);
drop function if exists public.active_access_grant(uuid);
drop function if exists public.has_premium_access(uuid, boolean, integer);
drop function if exists public.stripe_event_finish(text, text);
drop function if exists public.stripe_event_begin(text, text, boolean, timestamptz);
drop function if exists public.consume_email_verification(text, uuid);
drop function if exists public.consume_email_verification(text); -- pre-2026-11-29 signature
drop function if exists public.my_admin_status();

-- Tables, reverse dependency order (their policies + triggers go with them).
drop table if exists public.analytics_events;
drop table if exists public.roadmap_items;
drop table if exists public.site_settings;
drop table if exists public.manga_bookmarks;
drop table if exists public.manga_reading_progress;
drop table if exists public.manga_chapter_pages;
drop table if exists public.manga_chapters;
drop table if exists public.manga_arcs;
drop table if exists public.manga_volumes;
drop table if exists public.manga_series;
drop table if exists public.media_assets;
drop table if exists public.access_grants;
drop table if exists public.stripe_events;
drop table if exists public.billing_disputes;
drop table if exists public.billing_refunds;
drop table if exists public.billing_invoices;
drop table if exists public.subscriptions;
drop table if exists public.billing_customers;
drop table if exists public.email_verification_tokens;
drop table if exists public.reader_accounts;
drop table if exists public.app_admins;

-- Helpers that the dropped tables' policies and triggers used.
drop function if exists public.manga_sync_page_count();
drop function if exists public.is_admin();
drop function if exists public.manga_touch_updated_at();

commit;
