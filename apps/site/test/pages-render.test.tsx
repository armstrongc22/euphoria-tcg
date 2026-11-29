/**
 * @vitest-environment jsdom
 *
 * Public manga pages rendered with a fake Supabase client and a mocked
 * platform API (no network): the hub keeps the Founder List anchor with zero
 * chapters, legal drafts show the banner + the configured (or generic)
 * contact, and Premium says "Opening soon" while subscriptions are off.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const fake = vi.hoisted(() => {
  const tables: Record<string, unknown[]> = {};
  const rpcs: Record<string, unknown> = {};
  /** The Supabase session getSession() reports (null = signed out). */
  const auth: { session: unknown } = { session: null };
  type Result = { data: unknown; error: null };
  class Query implements PromiseLike<Result> {
    constructor(private readonly table: string) {}
    select(): this {
      return this;
    }
    eq(): this {
      return this;
    }
    lte(): this {
      return this;
    }
    order(): this {
      return this;
    }
    limit(): this {
      return this;
    }
    in(): this {
      return this;
    }
    then<A = Result, B = never>(
      onFulfilled?: ((v: Result) => A | PromiseLike<A>) | null,
      onRejected?: ((e: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return Promise.resolve<Result>({ data: tables[this.table] ?? [], error: null }).then(onFulfilled, onRejected);
    }
  }
  const client = {
    from: (table: string) => new Query(table),
    rpc: (name: string) => Promise.resolve({ data: rpcs[name] ?? [], error: null }),
    auth: {
      getSession: () => Promise.resolve({ data: { session: auth.session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  };
  return { tables, rpcs, auth, client };
});

const apiMock = vi.hoisted(() => ({
  me: vi.fn(),
  sendVerification: vi.fn(),
  confirmVerification: vi.fn(),
  checkout: vi.fn(),
  portal: vi.fn(),
  syncBilling: vi.fn(),
}));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => fake.client }));
vi.mock("../src/platform/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/api")>();
  return { ...actual, api: { ...actual.api, ...apiMock }, apiFetch: vi.fn(() => Promise.resolve({})) };
});

import { AuthProvider } from "../src/platform/auth";
import { loadPublicSettings } from "../src/platform/settings";
import { MangaHub } from "../src/platform/pages/MangaHub";
import { Legal } from "../src/platform/pages/Legal";
import { Premium } from "../src/platform/pages/Premium";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;

beforeEach(() => {
  // No Supabase env → the Founder List form shows its honest fallback; no
  // build-time support address unless a test sets one in settings.
  vi.stubEnv("VITE_SUPABASE_URL", "");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
  vi.stubEnv("VITE_SUPPORT_EMAIL", "");
  for (const k of Object.keys(fake.tables)) delete fake.tables[k];
  for (const k of Object.keys(fake.rpcs)) delete fake.rpcs[k];
  fake.auth.session = null;
  for (const fn of Object.values(apiMock)) fn.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

async function settings(values: Record<string, unknown>): Promise<void> {
  fake.tables["site_settings"] = Object.entries(values).map(([key, value]) => ({ key, value }));
  await loadPublicSettings(true);
}

async function mount(node: ReactElement, path = "/"): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>{node}</AuthProvider>
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  return host;
}

describe("MangaHub", () => {
  it("with no released chapters reads as the pre-launch page and keeps #kickstarter + the Founder List", async () => {
    await settings({ premium_enabled: false, kickstarter: { url: null, status: "prelaunch" } });
    fake.tables["manga_chapters"] = [];
    fake.rpcs["manga_upcoming_chapters"] = [];
    const host = await mount(<MangaHub />, "/manga");

    const ks = host.querySelector("section#kickstarter");
    expect(ks).not.toBeNull();
    // InterestForm without Supabase env → its blog-follow fallback, inside the anchor.
    expect(ks!.querySelector(".eu-signup__fallback")?.textContent).toContain("Signups open with the campaign");
    expect(host.textContent).toContain("Help bring Euphoria");
    expect(host.textContent).toContain("How to Support");
    expect(host.querySelector('a[href="/shop"]')?.textContent).toContain("Support through the shop");
    expect(host.textContent).toContain("Premium is on the way");
    // No empty-state chapter UI.
    expect(host.textContent).not.toContain("Latest chapters");
    expect(host.textContent).not.toMatch(/\b0 chapters\b/);
    expect(host.querySelector(".pf-mission")?.textContent).toContain("AI is helping us get EUPHORIA off the ground");
  });

  it("features the latest released chapter and never a draft the admin can see", async () => {
    await settings({ premium_enabled: true, premium_price_label: "$4.99 / month" });
    const day = 24 * 60 * 60 * 1000;
    const row = (over: Record<string, unknown>) => ({
      id: "x",
      slug: "x",
      number: 1,
      title: "x",
      summary: null,
      cover_asset_id: null,
      status: "published",
      publish_at: new Date(Date.now() - 3 * day).toISOString(),
      access_level: "free",
      free_from: null,
      preview_pages: 3,
      mature: false,
      featured: false,
      ...over,
    });
    fake.tables["manga_chapters"] = [
      row({ id: "d", slug: "secret-draft", title: "Secret Draft", status: "draft", featured: true, number: 3 }),
      row({ id: "a", slug: "the-awakening", title: "The Awakening", number: 1 }),
    ];
    const host = await mount(<MangaHub />, "/manga");
    expect(host.querySelector("#hub-featured-title")?.textContent).toBe("The Awakening");
    expect(host.querySelector('a[href="/manga/read/the-awakening"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Secret Draft");
    expect(host.textContent).toContain("Latest chapters");
    expect(host.querySelector("section#kickstarter")).not.toBeNull();
    expect(host.textContent).toContain("$4.99 / month");
  });
});

describe("Legal", () => {
  it("shows the draft banner and the support email from settings", async () => {
    await settings({ support_email: "help@example.test" });
    const host = await mount(<Legal doc="terms" />, "/terms");
    expect(host.querySelector(".pf-legal__banner")?.textContent).toBe(
      "Draft — pending legal review. Not yet in effect.",
    );
    expect(host.querySelector("h1")?.textContent).toBe("Terms of Use");
    const mail = host.querySelector('a[href="mailto:help@example.test"]');
    expect(mail?.textContent).toBe("help@example.test");
    expect(host.textContent).not.toContain("the contact address listed on this site");
  });

  it("falls back to generic contact wording when no address is configured", async () => {
    await settings({ support_email: null, premium_price_label: "$4.99 / month" });
    const host = await mount(<Legal doc="subscription" />, "/subscription-terms");
    expect(host.textContent).toContain("Draft — pending legal review. Not yet in effect.");
    expect(host.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(host.textContent).toContain("the contact address listed on this site");
    expect(host.textContent).toContain("currently $4.99 / month");
    expect(host.querySelector(".pf-legal__todo")?.textContent).toMatch(/^\[/);
  });
});

describe("Premium", () => {
  it('shows "Opening soon" and the Founder List when premium is disabled', async () => {
    await settings({ premium_enabled: false, premium_name: "EUPHORIA Premium" });
    const host = await mount(<Premium />, "/premium");
    expect(host.textContent).toContain("Opening soon");
    expect(host.querySelector('a[href="/manga#kickstarter"]')?.textContent).toContain("Founder List");
    // No checkout button while subscriptions are off.
    expect([...host.querySelectorAll("button")].some((b) => /subscribe/i.test(b.textContent ?? ""))).toBe(false);
    expect(apiMock.checkout).not.toHaveBeenCalled();
    expect(host.querySelector('a[href="/subscription-terms"]')).not.toBeNull();
  });

  it("asks a signed-out reader to create an account first when premium is enabled", async () => {
    await settings({ premium_enabled: true });
    const host = await mount(<Premium />, "/premium?checkout=cancelled");
    expect(host.querySelector('a[href="/account/signup?next=/premium"]')).not.toBeNull();
    expect(host.textContent).toContain("Checkout was cancelled");
  });

  describe("a verified reader ready to subscribe", () => {
    const signIn = (plans: string[] | undefined) => {
      fake.auth.session = { access_token: "t", user: { id: "11111111-1111-4111-8111-111111111111", email: "r@example.com" } };
      apiMock.me.mockResolvedValue({
        user: { id: "11111111-1111-4111-8111-111111111111", email: "r@example.com" },
        emailVerified: true,
        admin: { isAdmin: false, aal: "aal1" },
        premium: { active: false, source: null, subscription: null },
        billing: { checkoutEnabled: true, livemode: false, hasCustomer: false, ...(plans ? { plans } : {}) },
      });
      apiMock.checkout.mockReturnValue(new Promise(() => undefined)); // stay on the page
    };
    const labels = { premium_enabled: true, premium_price_label: "$4.99 / month", premium_price_label_yearly: "$49.99 / year" };
    const subscribeButton = (host: HTMLElement) =>
      [...host.querySelectorAll("button")].find((b) => /^Subscribe/.test(b.textContent ?? ""));

    it("chooses between monthly and yearly when the Worker sells both", async () => {
      signIn(["monthly", "yearly"]);
      await settings(labels);
      const host = await mount(<Premium />, "/premium");
      const radios = [...host.querySelectorAll<HTMLInputElement>('input[name="premium-plan"]')];
      expect(radios.map((r) => r.value)).toEqual(["monthly", "yearly"]);
      expect(radios[0]?.checked).toBe(true);
      expect(host.querySelector(".pf-plans")?.textContent).toContain("$49.99 / year");
      expect(host.querySelector(".pf-premium__price")?.textContent).toContain("$4.99 / month · $49.99 / year");
      expect(subscribeButton(host)?.textContent).toBe("Subscribe · $4.99 / month");

      await act(async () => radios[1]?.click());
      expect(subscribeButton(host)?.textContent).toBe("Subscribe · $49.99 / year");
      await act(async () => subscribeButton(host)?.click());
      expect(apiMock.checkout).toHaveBeenCalledWith("yearly");
    });

    it("names the plans Monthly and Annual, with the savings note, the same-access line and the tax note", async () => {
      signIn(["monthly", "yearly"]);
      await settings({ ...labels, premium_yearly_savings_label: "About two months free" });
      const host = await mount(<Premium />, "/premium");
      const plans = host.querySelector(".pf-plans")?.textContent ?? "";
      expect(plans).toContain("Monthly");
      expect(plans).toContain("Annual");
      expect(plans).toContain("About two months free");
      expect(plans).toContain("Both plans unlock exactly the same Premium chapters.");
      expect(host.querySelector(".pf-premium__save")?.textContent).toBe("About two months free");
      expect(host.textContent).toContain("Prices are in US dollars, before any tax");
      expect(host.textContent).toContain("What's the difference between Monthly and Annual?");
    });

    it("shows no choice, and buys monthly, while only monthly is on sale", async () => {
      signIn(undefined);
      await settings(labels);
      const host = await mount(<Premium />, "/premium");
      expect(host.querySelector('input[name="premium-plan"]')).toBeNull();
      expect(subscribeButton(host)?.textContent).toBe("Subscribe · $4.99 / month");
      await act(async () => subscribeButton(host)?.click());
      expect(apiMock.checkout).toHaveBeenCalledWith("monthly");
    });
  });

  describe("a reader who already has Premium outside Stripe", () => {
    const granted = (grant: { kind: string; endsAt: string | null }) => {
      fake.auth.session = { access_token: "t", user: { id: "11111111-1111-4111-8111-111111111111", email: "r@example.com" } };
      apiMock.me.mockResolvedValue({
        user: { id: "11111111-1111-4111-8111-111111111111", email: "r@example.com" },
        emailVerified: true,
        admin: { isAdmin: false, aal: "aal1" },
        premium: { active: true, source: "grant", subscription: null, grant },
        billing: { checkoutEnabled: true, livemode: false, hasCustomer: false, plans: ["monthly", "yearly"] },
      });
      apiMock.checkout.mockReturnValue(new Promise(() => undefined));
    };
    const labels = { premium_enabled: true, premium_price_label: "$4.99 / month", premium_price_label_yearly: "$49.99 / year" };
    const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");

    it("a carried-over Substack reader can subscribe now and is told billing starts when that time ends", async () => {
      granted({ kind: "substack_migration", endsAt: "2099-03-01T00:00:00Z" });
      await settings(labels);
      const host = await mount(<Premium />, "/premium");
      expect(host.textContent).toMatch(/Carried over from Substack: EUPHORIA Premium is yours until .*2099/);
      expect(host.textContent).toMatch(/Nothing is charged until .*2099/);
      const subscribe = [...host.querySelectorAll("button")].find((b) => /^Subscribe/.test(b.textContent ?? ""));
      expect(subscribe?.textContent).toMatch(/^Subscribe · \$4\.99 \/ month from .*2099/);
      await act(async () => subscribe?.click());
      expect(apiMock.checkout).toHaveBeenCalledWith("monthly");
    });

    it("a founding member with no end date has nothing to buy", async () => {
      granted({ kind: "founding_member", endsAt: null });
      await settings(labels);
      const host = await mount(<Premium />, "/premium");
      expect(host.textContent).toContain("Founding member: EUPHORIA Premium is yours, with nothing to pay.");
      expect(buttons(host).some((t) => /^Subscribe/.test(t))).toBe(false);
    });
  });
});
