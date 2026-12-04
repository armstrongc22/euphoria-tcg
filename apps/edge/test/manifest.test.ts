// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import type { ManifestSource } from "../src/db";
import { clearPublicVerdictCache } from "../src/routes/manga";
import { ADMIN, OTHER, USER, adminTok, harness, sessionFor, tok, type Harness } from "./fakes";

const COVER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function chapter(slug: string, over: Partial<ManifestSource["chapter"]> = {}, pages = 5): ManifestSource {
  return {
    chapter: {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      series_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      volume_id: null, arc_id: null, number: "3", slug, title: "The Trek", summary: null, synopsis: null,
      cover_asset_id: COVER, status: "published", publish_at: "2026-11-01T00:00:00Z",
      access_level: "premium", free_from: null, preview_pages: 2, mature: false, content_warning: null,
      reading_direction: null, view_mode: null, amazon_url: null, featured: false, announce: true, page_count: pages,
      ...over,
    },
    series: { slug: "euphoria", title: "EUPHORIA", default_reading_direction: "rtl", default_view_mode: "paged" },
    pages: Array.from({ length: pages }, (_, i) => ({
      id: `p${i}`, position: i + 1, is_spread: i === 3, alt_text: null,
      asset_id: `a${i}`, r2_key: `page/0000000${i}-0000-4000-8000-000000000000.webp`,
      content_type: "image/webp", width: 1600, height: 2400,
    })),
    prev: { slug: "two", title: "Two", number: "2" },
    next: null,
  };
}

interface Manifest {
  pages: Array<{ position: number; url: string | null; locked: boolean; isSpread: boolean; alt: string | null }>;
  access: { entitled: boolean; reason: string; previewPages: number; lockedPages: number; premiumEnabled: boolean };
  chapter: { readingDirection: string; viewMode: string; number: number; coverUrl: string };
  prev: { number: number } | null;
}

async function manifest(h: Harness, slug: string, token?: string, preview = false) {
  const res = await h.call("GET", `/api/chapters/${slug}/manifest${preview ? "?preview=1" : ""}`, { token });
  return { status: res.status, body: (await res.json()) as Manifest, headers: res.headers };
}

describe("chapter manifest — server-side premium enforcement", () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.repo.manifests.set("premium", chapter("premium"));
    h.repo.manifests.set("free", chapter("free", { access_level: "free" }));
    h.repo.manifests.set("draft", chapter("draft", { status: "draft", publish_at: null }));
    h.repo.manifests.set("scheduled", chapter("scheduled", { publish_at: "2027-01-01T00:00:00Z" }));
    h.repo.manifests.set("archived", chapter("archived", { status: "archived" }));
    h.repo.manifests.set("window", chapter("window", { free_from: "2026-11-15T00:00:00Z" }));
  });

  it("free chapters unlock every page for anonymous readers", async () => {
    const { status, body } = await manifest(h, "free");
    expect(status).toBe(200);
    expect(body.pages.every((p) => p.url && !p.locked)).toBe(true);
    expect(body.access.reason).toBe("free");
  });

  it("premium chapters give anonymous readers only the preview pages — locked pages carry no URL", async () => {
    const { body, headers } = await manifest(h, "premium");
    expect(body.pages.map((p) => p.locked)).toEqual([false, false, true, true, true]);
    expect(body.pages.filter((p) => p.locked).every((p) => p.url === null)).toBe(true);
    expect(body.access).toMatchObject({ entitled: false, reason: "signed_out", previewPages: 2, lockedPages: 3 });
    expect(headers.get("cache-control")).toBe("no-store");
  });

  it("signed-in non-subscribers are told why; subscribers get every page", async () => {
    let r = await manifest(h, "premium", tok(USER));
    expect(r.body.access.reason).toBe("not_subscribed");
    expect(r.body.pages.filter((p) => p.locked)).toHaveLength(3);

    h.repo.entitled.add(USER);
    r = await manifest(h, "premium", tok(USER));
    expect(r.body.access).toMatchObject({ entitled: true, reason: "subscriber", lockedPages: 0 });
    expect(r.body.pages.every((p) => p.url !== null)).toBe(true);
    expect(h.repo.entitlementCalls.at(-1)).toEqual({ userId: USER, livemode: false, grace: 7 });
  });

  it("an invalid token is treated as signed out, not as an error or a subscriber", async () => {
    h.repo.entitled.add(USER);
    const r = await manifest(h, "premium", "garbage-token");
    expect(r.status).toBe(200);
    expect(r.body.access.reason).toBe("signed_out");
  });

  it("premium chapters past free_from are free for everyone", async () => {
    const r = await manifest(h, "window");
    expect(r.body.access.reason).toBe("free_window");
    expect(r.body.pages.every((p) => !p.locked)).toBe(true);
  });

  it("unreleased chapters are 404 for everyone except an admin preview", async () => {
    for (const slug of ["draft", "scheduled", "archived"]) {
      expect((await manifest(h, slug)).status).toBe(404);
      expect((await manifest(h, slug, tok(USER, "aal2"), true)).status).toBe(404);
      // Another sign-in of the admin's that isn't unlocked, at aal1 or aal2, is not admin.
      expect((await manifest(h, slug, tok(ADMIN, "aal1", sessionFor(ADMIN, 2)), true)).status).toBe(404);
      expect((await manifest(h, slug, tok(ADMIN, "aal2", sessionFor(ADMIN, 2)), true)).status).toBe(404);
      const r = await manifest(h, slug, adminTok(h), true);
      expect(r.status).toBe(200);
      expect(r.body.access.reason).toBe("admin_preview");
      expect(r.body.pages.every((p) => !p.locked)).toBe(true);
    }
  });

  it("a scheduled chapter appears exactly at its publish time without any job", async () => {
    h.clock.now = Date.parse("2026-12-31T23:59:59Z");
    expect((await manifest(h, "scheduled")).status).toBe(404);
    h.clock.now = Date.parse("2027-01-01T00:00:00Z");
    expect((await manifest(h, "scheduled")).status).toBe(200);
  });

  it("applies series defaults and exposes spreads", async () => {
    const r = await manifest(h, "free");
    expect(r.body.chapter).toMatchObject({ readingDirection: "rtl", viewMode: "paged", number: 3, coverUrl: `/media/p/${COVER}` });
    expect(r.body.pages[3]!.isSpread).toBe(true);
    expect(r.body.prev?.number).toBe(2);
  });

  it("rejects malformed slugs and unknown chapters", async () => {
    expect((await h.call("GET", "/api/chapters/..%2Fetc/manifest")).status).toBe(404);
    expect((await manifest(h, "missing")).status).toBe(404);
  });

  it("uses the live entitlement in a live deployment", async () => {
    const live = harness({ STRIPE_MODE: "live", STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_TAX_MODE: "managed_payments" });
    live.repo.manifests.set("premium", chapter("premium"));
    await manifest(live, "premium", tok(OTHER));
    expect(live.repo.entitlementCalls.at(-1)?.livemode).toBe(true);
  });
});

describe("media delivery", () => {
  let h: Harness;
  const KEY = "page/00000000-0000-4000-8000-000000000000.webp";
  beforeEach(() => {
    clearPublicVerdictCache();
    h = harness();
    h.repo.manifests.set("free", chapter("free", { access_level: "free" }));
    h.store.objects.set(KEY, { body: new TextEncoder().encode("RIFF....WEBPdata").buffer as ArrayBuffer, contentType: "image/webp" });
  });

  it("serves a page only with a valid, unexpired signature", async () => {
    const { body } = await manifest(h, "free");
    const url = body.pages[0]!.url!;
    const ok = await h.call("GET", url);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/webp");
    expect(ok.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(ok.headers.get("cache-control")).toContain("private");

    expect((await h.call("GET", `/media/s/${KEY}`)).status).toBe(403);
    expect((await h.call("GET", url.replace(/s=[^&]+/, "s=AAAA"))).status).toBe(403);
    const otherKey = url.replace("00000000-0000-4000", "00000001-0000-4000");
    expect((await h.call("GET", otherKey)).status).toBe(403); // signature bound to the key

    h.clock.now += 2 * 60 * 60 * 1000; // past expiry
    expect((await h.call("GET", url)).status).toBe(403);
  });

  it("signed URLs are stable within an expiry bucket (browser cache friendly)", async () => {
    // Start mid-bucket: exactly on a boundary, +1s legitimately rolls to the next bucket.
    h.clock.now = Date.parse("2026-12-01T12:00:30Z");
    const a = (await manifest(h, "free")).body.pages[0]!.url;
    h.clock.now += 60_000;
    const b = (await manifest(h, "free")).body.pages[0]!.url;
    expect(a).toBe(b);
    h.clock.now += 5 * 60_000; // next bucket → new expiry, new signature
    const c = (await manifest(h, "free")).body.pages[0]!.url;
    expect(c).not.toBe(a);
  });

  it("honours If-None-Match with 304", async () => {
    const url = (await manifest(h, "free")).body.pages[0]!.url!;
    const res = await h.call("GET", url, { headers: { "if-none-match": `"${KEY}"` } });
    expect(res.status).toBe(304);
  });

  it("public media serves only assets the database marks public", async () => {
    const coverKey = "cover/11111111-0000-4000-8000-000000000000.webp";
    const coverId = "11111111-0000-4000-8000-000000000000";
    h.store.objects.set(coverKey, { body: new ArrayBuffer(4), contentType: "image/webp" });
    expect((await h.call("GET", `/media/p/${coverId}`)).status).toBe(404);
    clearPublicVerdictCache();
    h.repo.publicAssets.set(coverId, { r2_key: coverKey, content_type: "image/webp" });
    const res = await h.call("GET", `/media/p/${coverId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public");
    expect((await h.call("GET", "/media/p/not-a-uuid")).status).toBe(404);
  });

  it("public media serves a blog image while the database marks it public (a published post uses it)", async () => {
    const blogId = "b1060000-0000-4000-8000-000000000000";
    const blogKey = `blog/${blogId}.webp`;
    h.store.objects.set(blogKey, { body: new ArrayBuffer(4), contentType: "image/webp" });
    expect((await h.call("GET", `/media/p/${blogId}`)).status).toBe(404); // a draft's image
    clearPublicVerdictCache();
    h.repo.publicAssets.set(blogId, { r2_key: blogKey, content_type: "image/webp" });
    const res = await h.call("GET", `/media/p/${blogId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect((await h.call("HEAD", `/media/p/${blogId}`)).status).toBe(200);
    // Unsigned, the private route still refuses the same object.
    expect((await h.call("GET", `/media/s/${blogKey}`)).status).toBe(403);
  });

  it("paid page images have no public URL: unsigned, guessed, reused or cross-origin requests all fail", async () => {
    h.repo.manifests.set("premium", chapter("premium"));
    // An anonymous reader of a premium chapter gets no URL at all for locked pages.
    const locked = (await manifest(h, "premium")).body.pages.filter((p) => p.locked);
    expect(locked.length).toBeGreaterThan(0);
    expect(locked.every((p) => p.url === null)).toBe(true);

    // Knowing (or guessing) the storage key is useless without a signature.
    expect((await h.call("GET", `/media/s/${KEY}`)).status).toBe(403);
    expect((await h.call("HEAD", `/media/s/${KEY}`)).status).toBe(403);
    expect((await h.call("GET", `/media/s/${KEY}?e=9999999999&s=forged`)).status).toBe(403);

    // The public route never serves a page object, even if the database were to call it public.
    const pageAssetId = "00000000-0000-4000-8000-000000000000";
    clearPublicVerdictCache();
    h.repo.publicAssets.set(pageAssetId, { r2_key: KEY, content_type: "image/webp" });
    expect((await h.call("GET", `/media/p/${pageAssetId}`)).status).toBe(404);

    // A signed URL for one reader's free chapter can't be re-pointed at another object.
    const freeUrl = (await manifest(h, "free")).body.pages[0]!.url!;
    expect((await h.call("GET", freeUrl.replace("page/0000", "page/0001"))).status).toBe(403);
  });

  it("the browser keeps a page no longer than its signature lasts", async () => {
    const url = (await manifest(h, "free")).body.pages[0]!.url!;
    const exp = Number(/[?&]e=(\d+)/.exec(url)![1]);
    const left = exp - Math.floor(h.clock.now / 1000);
    expect((await h.call("GET", url)).headers.get("cache-control")).toBe(`private, max-age=${left}, immutable`);
    h.clock.now += 120_000;
    expect((await h.call("GET", url)).headers.get("cache-control")).toBe(`private, max-age=${left - 120}, immutable`);
  });

  it("locked pages carry no alt text (it can describe the page)", async () => {
    const src = chapter("premium");
    src.pages = src.pages.map((p) => ({ ...p, alt_text: `Panel ${p.position}` }));
    h.repo.manifests.set("premium", src);
    const pages = (await manifest(h, "premium")).body.pages;
    expect(pages.filter((p) => !p.locked).map((p) => p.alt)).toEqual(["Panel 1", "Panel 2"]);
    expect(pages.filter((p) => p.locked).every((p) => p.alt === null)).toBe(true);
  });

  it("a malformed %-escape in the path is a 404, not a crash", async () => {
    expect((await h.call("GET", "/media/s/%E0%A4%A")).status).toBe(404);
    expect((await h.call("GET", "/api/chapters/%E0%A4%A/manifest")).status).toBe(404);
  });

  it("limits uncached public-asset lookups per client (random ids each cost a database call)", async () => {
    const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
    for (let n = 1; n <= 120; n++) expect((await h.call("GET", `/media/p/${id(n)}`)).status).toBe(404);
    expect((await h.call("GET", `/media/p/${id(121)}`)).status).toBe(429);
    expect((await h.call("GET", `/media/p/${id(1)}`)).status).toBe(404); // cached verdict: not counted
  });
});

describe("rate-limit keys", () => {
  it("fold an IPv6 address into its /64 and leave IPv4 alone", async () => {
    const { clientKeyFor } = await import("../src/app");
    expect(clientKeyFor(null)).toBe("local");
    expect(clientKeyFor("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKeyFor("2001:db8:85a3:0042:1000:8a2e:0370:7334")).toBe("2001:db8:85a3:42::/64");
    expect(clientKeyFor("2001:DB8:85A3:42::1")).toBe("2001:db8:85a3:42::/64");
    expect(clientKeyFor("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientKeyFor("::1")).toBe("0:0:0:0::/64");
  });
});
