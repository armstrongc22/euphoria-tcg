/**
 * @vitest-environment jsdom
 *
 * /admin guard + shell. The Supabase client is mocked: my_admin_status() and
 * the MFA API return canned answers. (Real enforcement is in Postgres and the
 * Worker; this pins what the UI shows for each state.)
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "../src/platform/auth";
import { AdminLayout } from "../src/platform/admin/AdminLayout";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

type Status = { is_admin_account: boolean; mfa_required: boolean; aal: string; is_admin: boolean };

const h = vi.hoisted(() => {
  const state = {
    status: null as unknown,
    statusAfterVerify: null as unknown,
    verified: false,
    factors: [] as Array<{ id: string; factor_type: "totp"; status: "verified" | "unverified"; friendly_name?: string }>,
  };
  const session = { access_token: "tok", user: { id: "user-1", email: "admin@example.com" } };
  const client = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => undefined } } })),
      refreshSession: vi.fn(async () => ({ data: { session }, error: null })),
      mfa: {
        listFactors: vi.fn(async () => ({
          data: {
            all: state.factors,
            totp: state.factors.filter((f) => f.status === "verified"),
            phone: [],
            webauthn: [],
          },
          error: null,
        })),
        unenroll: vi.fn(async ({ factorId }: { factorId: string }) => {
          state.factors = state.factors.filter((f) => f.id !== factorId);
          return { data: { id: factorId }, error: null };
        }),
        enroll: vi.fn(async () => ({
          data: {
            id: "factor-new",
            type: "totp",
            totp: { qr_code: "data:image/svg+xml;utf-8,<svg></svg>", secret: "SECRETKEY123", uri: "otpauth://x" },
          },
          error: null,
        })),
        challengeAndVerify: vi.fn(async ({ code }: { factorId: string; code: string }) => {
          if (code !== "123456") return { data: null, error: { message: "Invalid TOTP code entered" } };
          state.verified = true;
          return { data: {}, error: null };
        }),
      },
    },
    rpc: vi.fn(async (fn: string) => {
      if (fn === "my_admin_status") {
        return { data: state.verified && state.statusAfterVerify ? state.statusAfterVerify : state.status, error: null };
      }
      return { data: null, error: null };
    }),
  };
  return { state, client };
});

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => h.client }));

const ME = {
  user: { id: "user-1", email: "admin@example.com" },
  emailVerified: true,
  admin: { isAdmin: false, aal: "aal1" },
  premium: { active: false, source: null, subscription: null },
  billing: { checkoutEnabled: false, livemode: false, hasCustomer: false },
};

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  h.state.status = null;
  h.state.statusAfterVerify = null;
  h.state.verified = false;
  h.state.factors = [];
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ME,
    })),
  );
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mount(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={["/admin"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<p data-testid="child">Overview content</p>} />
            </Route>
            <Route path="/account/login" element={<p>login page</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  return host;
}

/** Lets pending promises and effects settle until `check` passes. */
async function waitFor(check: () => boolean, tries = 50): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  expect(check()).toBe(true);
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const status = (s: Status) => s;

describe("AdminLayout", () => {
  it("shows a plain no-access message to non-admin accounts", async () => {
    h.state.status = status({ is_admin_account: false, mfa_required: false, aal: "aal1", is_admin: false });
    const host = mount();
    await waitFor(() => host.textContent?.includes("You don't have access to this page.") ?? false);
    expect(host.querySelector("nav")).toBeNull();
    expect(host.textContent).not.toMatch(/two-factor|admin|MFA/i);
    expect(host.querySelector("[data-testid=child]")).toBeNull();
  });

  it("asks an admin account at aal1 for the two-factor code", async () => {
    h.state.status = status({ is_admin_account: true, mfa_required: true, aal: "aal1", is_admin: false });
    h.state.factors = [{ id: "factor-1", factor_type: "totp", status: "verified", friendly_name: "Phone" }];
    const host = mount();
    await waitFor(() => host.querySelector("input[autocomplete=one-time-code]") !== null);
    expect(host.textContent).toContain("Two-factor verification");
    expect(host.querySelector("nav")).toBeNull();
    expect(host.querySelector("[data-testid=child]")).toBeNull();
  });

  it("verifies the code, refreshes the session and then shows the dashboard", async () => {
    h.state.status = status({ is_admin_account: true, mfa_required: true, aal: "aal1", is_admin: false });
    h.state.statusAfterVerify = status({ is_admin_account: true, mfa_required: true, aal: "aal2", is_admin: true });
    h.state.factors = [{ id: "factor-1", factor_type: "totp", status: "verified" }];
    const host = mount();
    await waitFor(() => host.querySelector("input[autocomplete=one-time-code]") !== null);
    const input = host.querySelector<HTMLInputElement>("input[autocomplete=one-time-code]")!;

    typeInto(input, "000000");
    act(() => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
    await waitFor(() => host.querySelector("[role=alert]")?.textContent?.includes("Invalid") ?? false);
    expect(h.client.auth.refreshSession).not.toHaveBeenCalled();

    typeInto(host.querySelector<HTMLInputElement>("input[autocomplete=one-time-code]")!, "123456");
    act(() => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
    await waitFor(() => host.querySelector("nav[aria-label='Dashboard sections']") !== null);
    expect(h.client.auth.mfa.challengeAndVerify).toHaveBeenLastCalledWith({ factorId: "factor-1", code: "123456" });
    expect(h.client.auth.refreshSession).toHaveBeenCalled();
    expect(host.querySelector("[data-testid=child]")).not.toBeNull();
  });

  it("enrolls a new authenticator after clearing an unfinished one", async () => {
    h.state.status = status({ is_admin_account: true, mfa_required: true, aal: "aal1", is_admin: false });
    h.state.factors = [{ id: "stale", factor_type: "totp", status: "unverified" }];
    const host = mount();
    await waitFor(() => [...host.querySelectorAll("button")].some((b) => b.textContent === "Set up two-factor"));
    const setup = [...host.querySelectorAll("button")].find((b) => b.textContent === "Set up two-factor")!;
    act(() => setup.click());
    await waitFor(() => host.querySelector("img.adm-qr") !== null);
    expect(h.client.auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: "stale" });
    expect(h.client.auth.mfa.enroll).toHaveBeenCalledWith(expect.objectContaining({ factorType: "totp" }));
    expect(host.querySelector("img.adm-qr")!.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(host.textContent).toContain("SECRETKEY123");
    expect(host.querySelector("input[autocomplete=one-time-code]")).not.toBeNull();
  });

  it("shows the dashboard shell with the sub-nav for an admin at aal2", async () => {
    h.state.status = status({ is_admin_account: true, mfa_required: true, aal: "aal2", is_admin: true });
    const host = mount();
    await waitFor(() => host.querySelector("nav[aria-label='Dashboard sections']") !== null);
    const nav = host.querySelector("nav[aria-label='Dashboard sections']")!;
    const links = [...nav.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Overview", "/admin"],
      ["Chapters", "/admin/chapters"],
      ["Blog", "/admin/blog"],
      ["Structure", "/admin/structure"],
      ["Subscribers", "/admin/subscribers"],
      ["Roadmap", "/admin/roadmap"],
      ["Settings", "/admin/settings"],
    ]);
    expect(host.textContent).toContain("Publishing dashboard");
    expect(host.querySelector("[data-testid=child]")).not.toBeNull();
    await waitFor(() => host.textContent?.includes("Test mode") ?? false);
    expect(h.client.auth.mfa.listFactors).not.toHaveBeenCalled();
  });

  it("marks admin pages noindex while mounted", async () => {
    h.state.status = status({ is_admin_account: false, mfa_required: false, aal: "aal1", is_admin: false });
    mount();
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).not.toBeNull();
    act(() => root?.unmount());
    root = null;
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).toBeNull();
  });
});
