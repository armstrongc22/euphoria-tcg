/**
 * @vitest-environment jsdom
 *
 * Admin → Subscribers: Premium granted outside Stripe (gifts, founding members,
 * Substack carry-overs). The Supabase client is faked; the SQL behind these
 * calls (admin-only, MFA, idempotent imports, claim on verification) is tested
 * on Postgres in packages/core/test/manga-platform.rls.test.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider } from "../src/platform/auth";
import { AdminSubscribers } from "../src/platform/admin/Subscribers";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const h = vi.hoisted(() => {
  const state = {
    rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    updates: [] as Array<{ table: string; values: Record<string, unknown>; id: unknown }>,
    waiting: [] as Array<Record<string, unknown>>,
  };
  const query = (table: string) => {
    let op: "select" | "update" = "select";
    let values: Record<string, unknown> = {};
    let id: unknown = null;
    const q = {
      select: () => q,
      is: () => q,
      order: () => q,
      limit: () => q,
      single: () => q,
      eq: (_col: string, v: unknown) => {
        id = v;
        return q;
      },
      update: (v: Record<string, unknown>) => {
        op = "update";
        values = v;
        return q;
      },
      then: (resolve: (r: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        if (op === "update") state.updates.push({ table, values, id });
        const data = op === "update" ? { id } : table === "access_grants" ? state.waiting : [];
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return q;
  };
  const session = { access_token: "tok", user: { id: "admin-1", email: "admin@example.com" } };
  const client = {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
    from: (table: string) => query(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      if (fn === "admin_grant_access") return { data: { id: "g1", user_id: null, email: args["p_email"] }, error: null };
      if (fn === "admin_import_grants") {
        const rows = args["p_rows"] as unknown[];
        return { data: { created: rows.length, updated: 0, linked: 1, problems: [] }, error: null };
      }
      return { data: [], error: null };
    },
  };
  return { state, client };
});

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => h.client }));

const ME = {
  user: { id: "admin-1", email: "admin@example.com" },
  emailVerified: true,
  admin: { isAdmin: true, aal: "aal2" },
  premium: { active: false, source: null, subscription: null, grant: null },
  billing: { checkoutEnabled: false, livemode: false, hasCustomer: false },
};

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  h.state.rpcCalls = [];
  h.state.updates = [];
  h.state.waiting = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ME })),
  );
  vi.stubGlobal("confirm", () => true);
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={["/admin/subscribers"]}>
        <AuthProvider>
          <AdminSubscribers />
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  return host;
}

const section = (host: HTMLElement, headingId: string) =>
  host.querySelector<HTMLElement>(`section[aria-labelledby="${headingId}"]`)!;

function field(scope: HTMLElement, label: string): HTMLInputElement | HTMLSelectElement {
  const l = [...scope.querySelectorAll("label")].find((x) => (x.textContent ?? "").startsWith(label));
  if (!l) throw new Error(`no label ${label}`);
  return document.getElementById(l.htmlFor) as HTMLInputElement | HTMLSelectElement;
}

async function setValue(el: HTMLInputElement | HTMLSelectElement, value: string): Promise<void> {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

describe("Admin → Subscribers: Premium outside Stripe", () => {
  it("grants a founding membership to an email address that hasn't signed up yet", async () => {
    const host = await mount();
    const form = section(host, "adm-email-grant-h");
    await setValue(field(form, "Email"), " Backer@Example.com ");
    await setValue(field(form, "Kind"), "founding_member");
    await setValue(field(form, "Reason"), "Kickstarter backer");
    await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();

    expect(h.state.rpcCalls.find((c) => c.fn === "admin_grant_access")?.args).toEqual({
      p_email: "backer@example.com",
      p_kind: "founding_member",
      p_reason: "Kickstarter backer",
      p_ends_at: null,
      p_reference: null,
    });
    expect(form.textContent).toContain("It applies when backer@example.com signs up and verifies that address.");
  });

  it("won't carry over a Substack subscriber without an end date", async () => {
    const host = await mount();
    const form = section(host, "adm-email-grant-h");
    await setValue(field(form, "Email"), "reader@example.com");
    await setValue(field(form, "Kind"), "substack_migration");
    await setValue(field(form, "Reason"), "Paid on Substack");
    await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    await settle();
    expect(h.state.rpcCalls.some((c) => c.fn === "admin_grant_access")).toBe(false);
    expect(form.textContent).toContain("Substack subscribers need an end date");
  });

  it("imports a Substack list: valid rows are sent, bad rows are listed, and nothing is guessed", async () => {
    const host = await mount();
    const panel = section(host, "adm-import-h");
    const csv = ["email,ends_at,subscriber_id", "a@example.com,2099-03-01,s1", "b@example.com,2099-04-01,s2", "broken,2099-01-01,s3"].join("\n");
    const input = panel.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name: "substack.csv", size: csv.length, text: async () => csv }] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await settle();

    expect(panel.textContent).toContain("substack.csv: 2 rows ready, 1 skipped.");
    expect(panel.textContent).toContain("Line 4: invalid email");
    const importButton = [...panel.querySelectorAll("button")].find((b) => /^Import 2 /.test(b.textContent ?? ""))!;
    expect(importButton.textContent).toBe("Import 2 substack subscriber grants");
    await act(async () => importButton.click());
    await settle();

    const call = h.state.rpcCalls.find((c) => c.fn === "admin_import_grants");
    expect(call?.args).toEqual({
      p_kind: "substack_migration",
      p_reason: "Paid subscriber on Substack",
      p_rows: [
        { email: "a@example.com", ends_at: "2099-03-01T23:59:59.000Z", reference: "s1" },
        { email: "b@example.com", ends_at: "2099-04-01T23:59:59.000Z", reference: "s2" },
      ],
    });
    expect(panel.textContent).toContain("2 new, 0 updated; 1 already matched a verified account.");
  });

  it("lists grants waiting for sign-up and can withdraw one", async () => {
    h.state.waiting = [
      {
        id: "g-wait", user_id: null, email: "later@example.com", kind: "gift", reference: null, claimed_at: null,
        reason: "Gift from a reader", starts_at: "2026-11-28T00:00:00Z", ends_at: "2099-01-01T00:00:00Z",
        granted_by: "admin-1", revoked_at: null, created_at: "2026-11-28T00:00:00Z",
      },
    ];
    const host = await mount();
    const list = section(host, "adm-waiting-h");
    expect(list.textContent).toContain("later@example.com · Gift · Gift from a reader");
    await act(async () => [...list.querySelectorAll("button")].find((b) => b.textContent === "Withdraw")!.click());
    await settle();
    expect(h.state.updates).toEqual([{ table: "access_grants", values: { revoked_at: expect.any(String) }, id: "g-wait" }]);
  });
});
