-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK for supabase/migrations/20261205120000_blog_posts.sql
--          and supabase/migrations/20261205120100_blog_posts_seed.sql
--
-- NOT a migration. This folder is never read by `supabase db push` or CI.
-- Run it by hand (SQL editor or psql) ONLY as a last resort. Hiding the blog
-- admin in the site, or unpublishing posts, leaves these objects in place,
-- which is harmless.
--
-- What it does:
--   * puts public.media_public_asset back to the manga platform's definition
--     (20261126170000), so it no longer serves blog images;
--   * drops public.blog_posts (every post, seeded or written in the admin, is
--     permanently deleted), its triggers and policies, and the functions
--     blog_blocks_valid and blog_posts_stamp_published;
--   * deletes the media_assets rows of kind 'blog'. An image that a chapter,
--     volume, roadmap item or chapter page also uses is not deleted: it is
--     relabelled 'artwork', so no manga cover goes blank. Its R2 key keeps the
--     blog/ prefix, which only a Worker that knows blog images serves: keep
--     that Worker, or re-upload such an image, if the Worker is rolled back too;
--   * restores the media_assets kind check to ('cover', 'page', 'artwork').
-- R2 image objects (blog/<uuid>.<ext>) are NOT deleted: remove them from the
-- bucket by hand if they should go too.
--
-- It never touches the manga catalogue, billing, reader accounts, the TCG or
-- site tables (profiles, match_history, owned_cards, reward_events,
-- active_decks, feedback_reports, interest_signups) or auth.*.
--
-- Safety: refuses to run unless you first execute, in the same session:
--   set euphoria.confirm_blog_rollback = 'yes';
-- Everything happens in one transaction, and the table is dropped WITHOUT
-- CASCADE: if anything unexpected depends on it, it fails and changes nothing.
-- After a rollback, remove both versions from the remote migration history
-- (supabase migration repair --status reverted 20261205120000 20261205120100)
-- before the migrations can be re-applied.
-- ════════════════════════════════════════════════════════════════════════════

begin;

do $$
begin
  if coalesce(current_setting('euphoria.confirm_blog_rollback', true), '') <> 'yes' then
    raise exception 'Refusing to roll back the blog: run  set euphoria.confirm_blog_rollback = ''yes'';  first';
  end if;
end
$$;

-- The manga platform's definition, verbatim (it must stop reading blog_posts
-- before the table goes).
create or replace function public.media_public_asset(p_asset_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('r2_key', a.r2_key, 'content_type', a.content_type)
    from public.media_assets a
   where a.id = p_asset_id
     -- Page images are never public, even if one is (mistakenly) used as a cover:
     -- readers only ever reach them through the manifest's signed URLs.
     and a.kind <> 'page'
     and (
       exists (select 1 from public.manga_chapters c
                where c.cover_asset_id = a.id
                  and c.status = 'published'
                  and (c.publish_at <= now() or c.announce))
       or exists (select 1 from public.manga_volumes v where v.cover_asset_id = a.id)
       or exists (select 1 from public.roadmap_items r
                   where r.image_asset_id = a.id and r.published)
     );
$$;
revoke all on function public.media_public_asset(uuid) from public, anon, authenticated;
grant execute on function public.media_public_asset(uuid) to service_role;

-- The posts (their policies, triggers, index and constraints go with them),
-- then the helpers they used.
drop table if exists public.blog_posts;
drop function if exists public.blog_posts_stamp_published();
drop function if exists public.blog_blocks_valid(jsonb);

-- Blog images.
update public.media_assets a
   set kind = 'artwork'
 where a.kind = 'blog'
   and (exists (select 1 from public.manga_chapters c where c.cover_asset_id = a.id)
        or exists (select 1 from public.manga_volumes v where v.cover_asset_id = a.id)
        or exists (select 1 from public.roadmap_items r where r.image_asset_id = a.id)
        or exists (select 1 from public.manga_chapter_pages p where p.asset_id = a.id));
delete from public.media_assets where kind = 'blog';

alter table public.media_assets drop constraint if exists media_assets_kind_check;
alter table public.media_assets add constraint media_assets_kind_check
  check (kind in ('cover', 'page', 'artwork'));

commit;
