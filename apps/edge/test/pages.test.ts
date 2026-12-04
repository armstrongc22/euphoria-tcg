// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  classifyPath,
  fillShell,
  META_END,
  META_START,
  pageHead,
  servePage,
  SHELL_PATH,
  SupabasePublicLookup,
  type AssetFetcher,
  type PageInfo,
  type PublicLookup,
} from "../src/pages";

const ORIGIN = "https://euphoriauniverse.com";
const SHELL = `<!doctype html><html lang="en" data-route="*"><head>${META_START}
    <title>Default</title>
    ${META_END}</head><body><div id="root"></div></body></html>`;

/** Static assets: a few prerendered files, the shell, and the 404 page for anything else. */
function assets(files: Record<string, string> = {}, shell: string | null = SHELL): AssetFetcher & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async fetch(req: Request) {
      const path = new URL(req.url).pathname;
      seen.push(path);
      if (path === SHELL_PATH && shell !== null) return new Response(shell, { status: 200 });
      const body = files[path];
      if (body !== undefined) return new Response(body, { status: 200 });
      return new Response("<h1>Not found</h1>", { status: 404 });
    },
  };
}

function lookup(posts: Record<string, PageInfo> = {}, chapters: Record<string, PageInfo> = {}): PublicLookup {
  return {
    blogPost: async (slug) => posts[slug] ?? null,
    chapter: async (slug) => chapters[slug] ?? null,
  };
}

const get = (path: string, method = "GET") => new Request(`${ORIGIN}${path}`, { method });

describe("classifyPath", () => {
  it("knows the app-only screens", () => {
    for (const p of ["/account", "/account/login", "/admin", "/admin/blog/123", "/admin/", "/manga/read/chapter-1"]) {
      expect(classifyPath(p), p).toEqual({ kind: "app" });
    }
  });
  it("knows blog posts and chapters by slug", () => {
    expect(classifyPath("/blog/port-troy")).toEqual({ kind: "blog", slug: "port-troy" });
    expect(classifyPath("/blog/port-troy/")).toEqual({ kind: "blog", slug: "port-troy" });
    expect(classifyPath("/manga/chapter/the-trek")).toEqual({ kind: "chapter", slug: "the-trek" });
  });
  it("leaves everything else to the 404 page", () => {
    for (const p of ["/", "/blog", "/nope", "/blog/Port-Troy", "/blog/a/b", "/blog/bad--slug", "/manga/read/x/y", "/accounts", "/administrator"]) {
      expect(classifyPath(p), p).toBeNull();
    }
    expect(classifyPath(`/blog/${"a".repeat(81)}`)).toBeNull();
  });
});

describe("servePage", () => {
  it("serves an existing file untouched, without a lookup", async () => {
    const a = assets({ "/manga/chapters": "<p>prerendered</p>" });
    const l = { blogPost: vi.fn(), chapter: vi.fn() };
    const res = await servePage(get("/manga/chapters"), a, l);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<p>prerendered</p>");
    expect(l.blogPost).not.toHaveBeenCalled();
    expect(l.chapter).not.toHaveBeenCalled();
    expect(a.seen).toEqual(["/manga/chapters"]);
  });

  it("serves a prerendered post only while it is still published", async () => {
    const a = assets({ "/blog/port-troy": "<p>prerendered</p>" });
    const live = await servePage(get("/blog/port-troy"), a, lookup({ "port-troy": { title: "Port Troy", description: "" } }));
    expect(live.status).toBe(200);
    expect(await live.text()).toBe("<p>prerendered</p>");
    const gone = await servePage(get("/blog/port-troy"), a, lookup());
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("Not found");
    const broken: PublicLookup = { blogPost: async () => { throw new Error("down"); }, chapter: async () => null };
    const unsure = await servePage(get("/blog/port-troy"), a, broken);
    expect(unsure.status).toBe(200);
  });

  it("serves the shell for a post published after the build, with its title and description", async () => {
    const res = await servePage(
      get("/blog/new-dispatch"),
      assets(),
      lookup({ "new-dispatch": { title: "A <New> Dispatch", description: 'Say "hello"', publishedAt: "2026-12-05T10:00:00Z" } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    const html = await res.text();
    expect(html).toContain("<title>A &lt;New&gt; Dispatch · Euphoria Universe</title>");
    expect(html).toContain('<meta name="description" content="Say &quot;hello&quot;" />');
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/blog/new-dispatch" />`);
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html).toContain('<meta property="article:published_time" content="2026-12-05T10:00:00Z" />');
    expect(html).not.toContain("<title>Default</title>");
    expect(html).toContain('data-route="*"');
  });

  it("answers an unknown or unpublished post with the real 404", async () => {
    const res = await servePage(get("/blog/draft-post"), assets(), lookup());
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Not found");
  });

  it("serves a published chapter's page and 404s an unreleased one", async () => {
    const l = lookup({}, { "the-trek": { title: "Chapter 3: The Trek", description: "Into the desert." } });
    const ok = await servePage(get("/manga/chapter/the-trek"), assets(), l);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("<title>Chapter 3: The Trek · Euphoria Universe</title>");
    expect((await servePage(get("/manga/chapter/next-week"), assets(), l)).status).toBe(404);
  });

  it("serves app-only screens from the shell, never indexed", async () => {
    for (const p of ["/admin/blog/new", "/account/verify", "/manga/read/the-trek"]) {
      const res = await servePage(get(p), assets(), lookup());
      expect(res.status, p).toBe(200);
      expect(res.headers.get("x-robots-tag"), p).toBe("noindex");
      expect(await res.text(), p).toContain('<meta name="robots" content="noindex" />');
    }
  });

  it("keeps a real 404 for other paths", async () => {
    const res = await servePage(get("/no-such-page"), assets(), lookup());
    expect(res.status).toBe(404);
  });

  it("says 503 (not 404) when the database can't be reached", async () => {
    const broken: PublicLookup = {
      blogPost: async () => {
        throw new Error("down");
      },
      chapter: async () => null,
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await servePage(get("/blog/whatever"), assets(), broken);
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("falls back to the 404 when there is no shell or no database config", async () => {
    expect((await servePage(get("/admin"), assets({}, null), lookup())).status).toBe(404);
    expect((await servePage(get("/blog/x"), assets(), null)).status).toBe(404);
    expect((await servePage(get("/admin"), assets({}, "<html>no markers</html>"), lookup())).status).toBe(404);
  });

  it("answers HEAD without a body and passes other methods through", async () => {
    const head = await servePage(get("/admin", "HEAD"), assets(), lookup());
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const post = await servePage(get("/admin", "POST"), assets(), lookup());
    expect(post.status).toBe(404);
  });
});

describe("pageHead and fillShell", () => {
  it("clips a long description to 160 characters", () => {
    const head = pageHead(ORIGIN, "/blog/x", { kind: "blog", slug: "x" }, { title: "X", description: "word ".repeat(80) });
    const d = /name="description" content="([^"]*)"/.exec(head)![1]!;
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith("…")).toBe(true);
  });
  it("replaces only what lies between the markers", () => {
    const out = fillShell(`a${META_START}old${META_END}b`, "<title>T</title>")!;
    expect(out.startsWith(`a${META_START}`)).toBe(true);
    expect(out.endsWith(`${META_END}b`)).toBe(true);
    expect(out).toContain("<title>T</title>");
    expect(out).not.toContain("old");
  });
});

describe("SupabasePublicLookup", () => {
  it("reads with the public key only, published posts only, and remembers answers for a minute", async () => {
    let t = 0;
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify([{ title: "Port Troy", summary: "A port.", published_at: "2026-07-06T00:07:00Z" }]));
    }) as unknown as typeof fetch;
    const l = new SupabasePublicLookup({ url: "https://x.supabase.co", anonKey: "pk" }, fetchImpl, () => t);
    expect(await l.blogPost("port-troy")).toEqual({ title: "Port Troy", description: "A port.", publishedAt: "2026-07-06T00:07:00Z" });
    await l.blogPost("port-troy");
    expect(calls).toHaveLength(1);
    t = 61_000;
    await l.blogPost("port-troy");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(
      "https://x.supabase.co/rest/v1/blog_posts?select=title,summary,published_at&status=eq.published&slug=eq.port-troy&limit=1",
    );
    expect(calls[0]!.headers).toEqual({ apikey: "pk", Accept: "application/json" });
  });

  it("names chapters by number and title, and throws on a database error", async () => {
    const ok = new SupabasePublicLookup(
      { url: "https://x.supabase.co", anonKey: "pk" },
      (async () => new Response(JSON.stringify([{ title: "The Trek", number: "3.00", summary: null }]))) as unknown as typeof fetch,
    );
    expect(await ok.chapter("the-trek")).toEqual({ title: "Chapter 3: The Trek", description: 'Read chapter 3 of EUPHORIA, "The Trek".' });
    const bad = new SupabasePublicLookup(
      { url: "https://x.supabase.co", anonKey: "pk" },
      (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch,
    );
    await expect(bad.blogPost("x")).rejects.toThrow("500");
  });
});
