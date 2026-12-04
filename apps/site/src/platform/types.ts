/**
 * Shapes shared by the manga platform UI. Database rows mirror
 * supabase/migrations/20261126170000_manga_platform.sql; API shapes mirror
 * apps/edge/src/routes/*.ts. Keep them in sync with those files.
 */

export type ChapterStatus = "draft" | "published" | "archived";
export type AccessLevel = "free" | "premium";
export type ReadingDirection = "rtl" | "ltr";
export type ViewMode = "vertical" | "paged";

/** public.manga_chapters (anon/authenticated see released rows only; admins see all). */
export interface ChapterRow {
  id: string;
  series_id: string;
  volume_id: string | null;
  arc_id: string | null;
  /** numeric(7,2) arrives as a string or number depending on the client path. */
  number: number | string;
  slug: string;
  title: string;
  summary: string | null;
  synopsis: string | null;
  cover_asset_id: string | null;
  status: ChapterStatus;
  publish_at: string | null;
  access_level: AccessLevel;
  free_from: string | null;
  preview_pages: number;
  mature: boolean;
  content_warning: string | null;
  reading_direction: ReadingDirection | null;
  view_mode: ViewMode | null;
  amazon_url: string | null;
  featured: boolean;
  announce: boolean;
  page_count: number;
  created_at: string;
  updated_at: string;
}

export interface VolumeRow {
  id: string;
  series_id: string;
  number: number;
  title: string | null;
  synopsis: string | null;
  cover_asset_id: string | null;
  amazon_url: string | null;
}

export interface ArcRow {
  id: string;
  series_id: string;
  slug: string;
  title: string;
  description: string | null;
  sort: number;
}

/** manga_upcoming_chapters() — announced, not yet released teasers. */
export interface UpcomingChapter {
  slug: string;
  number: number | string;
  title: string;
  summary: string | null;
  cover_asset_id: string | null;
  publish_at: string;
  access_level: AccessLevel;
}

export interface ReaderAccountRow {
  user_id: string;
  display_name: string | null;
  view_mode: "auto" | ViewMode;
  reading_direction: "auto" | ReadingDirection;
  mature_ack_at: string | null;
  notify_new_chapters: boolean;
  notify_news: boolean;
  email_verified_at: string | null;
  verified_email: string | null;
}

export type RoadmapCategory =
  | "artist_hiring"
  | "funding_milestone"
  | "commissioned_art"
  | "production_update"
  | "manga"
  | "rpg";

export interface RoadmapItem {
  id: string;
  category: RoadmapCategory;
  title: string;
  body: string | null;
  status: "planned" | "in_progress" | "done";
  goal_amount_cents: number | null;
  current_amount_cents: number | null;
  amount_note: string | null;
  image_asset_id: string | null;
  sort: number;
  published: boolean;
  published_at: string | null;
}

/** Public site settings (site_settings where is_public). Every field optional: an admin may delete any. */
export interface PublicSettings {
  premium_enabled?: boolean;
  mission_message?: string;
  premium_name?: string;
  premium_price_label?: string;
  premium_price_label_yearly?: string;
  premium_yearly_savings_label?: string;
  premium_benefits?: string[];
  kickstarter?: { url: string | null; status: string };
  amazon?: { store_url: string | null };
  support_email?: string | null;
  roadmap_enabled?: boolean;
}

/** GET /api/me */
export interface Me {
  user: { id: string; email: string | null };
  emailVerified: boolean;
  /** False while the site can't send verification email (no email sender configured). Absent means available. */
  emailVerificationAvailable?: boolean;
  /** isAdmin: an admin account whose sign-in session is unlocked (PIN + emailed code). */
  admin: { isAdmin: boolean };
  premium: {
    active: boolean;
    source: "subscription" | "grant" | null;
    subscription: {
      status: string;
      currentPeriodEnd: string | null;
      cancelAtPeriodEnd: boolean;
      /** A scheduled end (the billing portal's cancel sets this to the period end). Absent from older Workers. */
      cancelAt?: string | null;
      canceledAt: string | null;
    } | null;
    /** Premium granted outside Stripe (absent from older Workers). endsAt null = no end. */
    grant?: { kind: GrantKind; endsAt: string | null } | null;
  };
  /** plans: what the Worker sells (absent from older Workers: treat as monthly only). */
  billing: { checkoutEnabled: boolean; livemode: boolean; hasCustomer: boolean; plans?: Plan[] };
}

/** A subscription plan (POST /api/billing/checkout {plan}). "yearly" is sold as Annual. */
export type Plan = "monthly" | "yearly";

/** Premium granted outside Stripe (public.access_grants.kind). */
export type GrantKind = "complimentary" | "gift" | "founding_member" | "substack_migration";

export type AccessReason =
  | "free"
  | "free_window"
  | "subscriber"
  | "preview"
  | "admin_preview"
  | "signed_out"
  | "not_subscribed";

/** GET /api/chapters/:slug/manifest */
export interface Manifest {
  chapter: {
    id: string;
    slug: string;
    number: number;
    title: string;
    summary: string | null;
    synopsis: string | null;
    coverUrl: string | null;
    publishAt: string | null;
    status: ChapterStatus;
    accessLevel: AccessLevel;
    freeFrom: string | null;
    mature: boolean;
    contentWarning: string | null;
    readingDirection: ReadingDirection;
    viewMode: ViewMode;
    amazonUrl: string | null;
    pageCount: number;
  };
  series: { slug: string; title: string } | null;
  access: {
    entitled: boolean;
    reason: AccessReason;
    previewPages: number;
    lockedPages: number;
    premiumEnabled: boolean;
  };
  pages: Array<{
    position: number;
    width: number | null;
    height: number | null;
    isSpread: boolean;
    alt: string | null;
    /** Signed, short-lived. null when locked. */
    url: string | null;
    locked: boolean;
  }>;
  prev: { slug: string; title: string; number: number } | null;
  next: { slug: string; title: string; number: number } | null;
  /** When the earliest signed URL expires; re-fetch the manifest before this. */
  expiresAt: string | null;
}

export interface MediaAsset {
  id: string;
  /** blog: a blog post's cover or body image (public once a published post uses it). */
  kind: "cover" | "page" | "artwork" | "blog";
  r2_key: string;
  content_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  sha256: string;
  original_filename: string | null;
  created_by: string;
}
