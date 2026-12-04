/**
 * @vitest-environment jsdom
 *
 * Admin → Overview renders admin_metrics() as returned. The SQL that produces
 * these numbers is tested on Postgres (packages/core/test/manga-platform.rls.test.ts);
 * this checks the page shows them, and computes only rates and sums from them.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({ metrics: {} as Record<string, unknown>, calls: [] as unknown[] }));

vi.mock("../src/platform/admin/adminDb", () => ({
  rpc: async (fn: string, args: unknown) => {
    h.calls.push({ fn, args });
    return h.metrics;
  },
  errorText: (e: unknown) => String(e),
}));
vi.mock("../src/platform/admin/kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/admin/kit")>();
  return { ...actual, useBillingMode: () => ({ livemode: false, known: true, ready: true }) };
});

import { AdminOverview } from "../src/platform/admin/Overview";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter>
        <AdminOverview />
      </MemoryRouter>,
    );
  });
  for (let i = 0; i < 3; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
  return host;
}

const rowsOf = (host: HTMLElement, label: string) => {
  const table = host.querySelector(`[aria-label="${label}"] table`) ?? host.querySelector(`table[aria-label="${label}"]`);
  return [...(table?.querySelectorAll("tbody tr") ?? [])].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent ?? ""),
  );
};

describe("AdminOverview", () => {
  it("shows the funnel, channels, churn, money and geography from admin_metrics", async () => {
    h.metrics = {
      active_subscribers: 2,
      active_at_start: 8,
      ended_subscriptions: 1,
      active_by_interval: { month: 1, year: 1 },
      mrr: { usd: 916 },
      mrr_by_interval: { month: { usd: 499 }, year: { usd: 417 } },
      failed_payments: 1,
      revenue: { gross: { usd: 5449 }, tax: { usd: 450 }, refunds: { usd: 1000 } },
      funnel: { readers: 3, paywall_viewers: 1, signups: 1, checkout_starters: 1, new_subscribers: 1 },
      channels: [
        { channel: "Substack", readers: 1, signups: 1, checkout_starters: 1, new_subscribers: 1 },
        { channel: "WEBTOON", readers: 1, signups: 0, checkout_starters: 0, new_subscribers: 0 },
      ],
      reader_countries: [{ country: "US", readers: 2, checkout_starts: 1 }],
      billing_countries: [{ country: "BR", payers: 1, invoices: 1 }],
      invoices_to_review: [
        {
          stripe_invoice_id: "in_y", user_id: null, billing_country: "BR", review_reason: "billing_country_not_offered",
          amount_paid: 4999, currency: "usd", paid_at: "2026-12-01T00:00:00Z",
        },
      ],
      chapters: [
        { id: "c1", slug: "one", number: 1, title: "One", opens: 4, unique_readers: 4, completions: 3, unique_completions: 3, paywall_views: 0 },
      ],
    };
    const host = await mount();
    const text = host.textContent ?? "";
    expect(text).toContain("12.5%"); // churn: 1 ended of 8 at the start
    expect(text).toContain("1 paid invoice needs a look");
    expect(text).toMatch(/\$39\.99/); // net before fees: 54.49 − 4.50 − 10.00
    expect(text).toMatch(/\$109\.92/); // run rate: 9.16 × 12

    expect(rowsOf(host, "Reader funnel")).toEqual([
      ["Read a chapter", "3", "—", "—"],
      ["Saw the paywall", "1", "33.3%", "33.3%"],
      ["Signed up", "1", "33.3%", "100.0%"],
      ["Started checkout", "1", "33.3%", "100.0%"],
      ["Subscribed", "1", "33.3%", "100.0%"],
    ]);
    expect(rowsOf(host, "Channels")).toEqual([
      ["Substack", "1", "1", "1", "1", "100.0%"],
      ["WEBTOON", "1", "0", "0", "0", "0.0%"],
    ]);
    expect(rowsOf(host, "Payers by billing country")).toEqual([["BR", "1", "1"]]);
    expect(rowsOf(host, "Invoices to review")[0]?.[2]).toMatch(/isn't in/);
    expect(rowsOf(host, "Per-chapter reader stats")[0]).toContain("75.0%");
  });

  it("leads with the two things to publish: manga chapters and the blog", async () => {
    h.metrics = { active_at_start: 0, ended_subscriptions: 0, funnel: { readers: 0 } };
    const host = await mount();
    const nav = host.querySelector("nav[aria-label='Publish']")!;
    expect([...nav.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Chapters", "/admin/chapters"],
      ["New chapter", "/admin/chapters/new"],
      ["Blog posts", "/admin/blog"],
      ["New post", "/admin/blog/new"],
    ]);
  });

  it("shows a dash, not 0%, when a rate has no denominator", async () => {
    h.metrics = { active_at_start: 0, ended_subscriptions: 0, funnel: { readers: 0 } };
    const host = await mount();
    const churn = [...host.querySelectorAll(".adm-tile")].find((t) => t.textContent?.startsWith("Churn"));
    expect(churn?.querySelector(".adm-tile__value")?.textContent).toBe("—");
    expect(host.textContent).not.toContain("needs a look");
  });
});
