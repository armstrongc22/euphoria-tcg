/**
 * @vitest-environment jsdom
 *
 * /admin guard + shell. The Supabase client (my_admin_status) and the Worker's
 * unlock routes are mocked with canned answers. (Real enforcement is in
 * Postgres and the Worker; this pins what the UI shows for each step.)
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

const PIN = "4815162";
const CODE = "12345678";
const MAILBOX = "admin@euphoriauniverse.com";

const h = vi.hoisted(() => {
  const state = {
    adminAccount: true,
    pinSet: true,
    pinLockedUntil: null as string | null,
    unlocked: false,
    calls: [] as Array<{ path: string; body: unknown }>,
  };
  const session = { access_token: "tok", user: { id: "user-1", email: "admin@example.com" } };
  const client = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => undefined } } })),
    },
    rpc: vi.fn(async (fn: string) => {
      if (fn !== "my_admin_status") return { data: null, error: null };
      return {
        data: {
          is_admin_account: state.adminAccount,
          mfa_required: state.adminAccount,
          pin_set: state.pinSet,
          pin_locked_until: state.pinLockedUntil,
          unlocked_until: state.unlocked ? "2026-12-05T20:00:00Z" : null,
          is_admin: state.adminAccount && state.unlocked,
        },
        error: null,
      };
    }),
  };
  return { state, client };
});

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => h.client }));

const ME = {
  user: { id: "user-1", email: "admin@example.com" },
  emailVerified: true,
  admin: { isAdmin: false },
  premium: { active: false, source: null, subscription: null },
  billing: { checkoutEnabled: false, livemode: false, hasCustomer: false },
};

/** The Worker, as far as the gate uses it. */
function worker(path: string, body: Record<string, unknown>): [number, unknown] {
  const sent = { sent: true, to: MAILBOX, expiresAt: "2026-12-05T12:10:00Z" };
  switch (path) {
    case "/api/me":
      return [200, { ...ME, admin: { isAdmin: h.state.unlocked } }];
    case "/api/admin/setup/code":
      return [200, sent];
    case "/api/admin/setup/pin":
      if (body["code"] !== CODE) return [403, { error: "wrong_code", message: "That code isn't right.", attemptsLeft: 4 }];
      h.state.pinSet = true;
      h.state.unlocked = true;
      return [200, { unlocked: true, unlockedUntil: "2026-12-05T20:00:00Z" }];
    case "/api/admin/unlock/pin":
      return body["pin"] === PIN
        ? [200, sent]
        : [403, { error: "wrong_pin", message: "That PIN isn't right.", attemptsLeft: 4 }];
    case "/api/admin/unlock/code":
      if (body["code"] !== CODE) return [403, { error: "wrong_code", message: "That code isn't right.", attemptsLeft: 2 }];
      h.state.unlocked = true;
      return [200, { unlocked: true, unlockedUntil: "2026-12-05T20:00:00Z" }];
    case "/api/admin/lock":
      h.state.unlocked = false;
      return [200, { locked: true }];
    default:
      return [404, { error: "not_found" }];
  }
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Object.assign(h.state, { adminAccount: true, pinSet: true, pinLockedUntil: null, unlocked: false, calls: [] });
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      h.state.calls.push({ path, body });
      const [status, data] = worker(path, body);
      return { ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => data };
    }),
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

/** The input whose label reads `label`. */
function field(host: HTMLElement, label: string): HTMLInputElement {
  const l = [...host.querySelectorAll("label")].find((x) => x.querySelector("span")?.textContent === label);
  expect(l, label).toBeDefined();
  return l!.querySelector("input")!;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (host: HTMLElement, text: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent === text);
  expect(b, text).toBeDefined();
  return b!;
};
const submit = (host: HTMLElement) => act(() => host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
const alertText = (host: HTMLElement) => host.querySelector("[role=alert]")?.textContent ?? "";
const dashboard = (host: HTMLElement) => host.querySelector("nav[aria-label='Dashboard sections']") !== null;
const posted = (path: string) => h.state.calls.filter((c) => c.path === path).map((c) => c.body);

describe("AdminLayout", () => {
  it("shows a plain no-access message to non-admin accounts", async () => {
    h.state.adminAccount = false;
    const host = mount();
    await waitFor(() => host.textContent?.includes("You don't have access to this page.") ?? false);
    expect(host.querySelector("nav")).toBeNull();
    expect(host.textContent).not.toMatch(/PIN|admin|code/i);
    expect(host.querySelector("[data-testid=child]")).toBeNull();
  });

  it("first time: emails a setup code, then sets the PIN and opens the dashboard", async () => {
    h.state.pinSet = false;
    const host = mount();
    await waitFor(() => host.textContent?.includes("Set your admin PIN") ?? false);
    expect(dashboard(host)).toBe(false);
    act(() => button(host, "Email the setup code").click());
    await waitFor(() => host.textContent?.includes(MAILBOX) ?? false);
    expect(posted("/api/admin/setup/code")).toHaveLength(1);

    typeInto(field(host, "Code from the email"), "1234 5678");
    typeInto(field(host, "New PIN (7 digits)"), "1234567");
    typeInto(field(host, "Repeat the new PIN"), "1234567");
    submit(host);
    await waitFor(() => alertText(host).includes("too easy to guess"));
    typeInto(field(host, "New PIN (7 digits)"), PIN);
    typeInto(field(host, "Repeat the new PIN"), "4815160");
    submit(host);
    await waitFor(() => alertText(host).includes("don't match"));
    expect(posted("/api/admin/setup/pin")).toHaveLength(0);
    expect(field(host, "New PIN (7 digits)").type).toBe("password");

    typeInto(field(host, "Repeat the new PIN"), PIN);
    submit(host);
    await waitFor(() => dashboard(host));
    expect(posted("/api/admin/setup/pin")).toEqual([{ code: CODE, pin: PIN }]);
    expect(host.querySelector("[data-testid=child]")).not.toBeNull();
  });

  it("unlocks with the PIN, then the emailed code, explaining each refusal", async () => {
    const host = mount();
    await waitFor(() => host.textContent?.includes("Unlock the dashboard") ?? false);
    expect(host.querySelector("[aria-current=step]")?.textContent).toBe("2. PIN");
    const pin = field(host, "Admin PIN");
    expect(pin.type).toBe("password");

    typeInto(pin, "0000000");
    submit(host);
    await waitFor(() => alertText(host).includes("4 tries left"));
    typeInto(field(host, "Admin PIN"), PIN);
    submit(host);
    await waitFor(() => host.querySelector("[aria-current=step]")?.textContent === "3. Emailed code");
    expect(host.textContent).toContain(MAILBOX);
    expect(posted("/api/admin/unlock/pin").at(-1)).toEqual({ pin: PIN });

    typeInto(field(host, "Code from the email"), "99999999");
    submit(host);
    await waitFor(() => alertText(host).includes("2 tries left for this code"));
    typeInto(field(host, "Code from the email"), "1234-5678");
    submit(host);
    await waitFor(() => dashboard(host));
    expect(posted("/api/admin/unlock/code").at(-1)).toEqual({ code: CODE });
    // The nav's admin state is refreshed with it.
    expect(h.state.calls.filter((c) => c.path === "/api/me").length).toBeGreaterThanOrEqual(2);
  });

  it("asking for a new code goes back to the PIN", async () => {
    const host = mount();
    await waitFor(() => host.textContent?.includes("Unlock the dashboard") ?? false);
    typeInto(field(host, "Admin PIN"), PIN);
    submit(host);
    await waitFor(() => host.textContent?.includes(MAILBOX) ?? false);
    act(() => button(host, "enter the PIN again for a new code").click());
    await waitFor(() => host.querySelector("[aria-current=step]")?.textContent === "2. PIN");
    expect(field(host, "Admin PIN").value).toBe("");
  });

  it("says when the PIN is locked", async () => {
    h.state.pinLockedUntil = new Date(Date.now() + 10 * 60_000).toISOString();
    const host = mount();
    await waitFor(() => alertText(host).includes("locked until"));
  });

  it("shows the dashboard shell with the sub-nav to an unlocked admin, and Lock locks it", async () => {
    h.state.unlocked = true;
    const host = mount();
    await waitFor(() => dashboard(host));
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
    expect(host.textContent).toContain("Unlocked until");
    expect(host.querySelector("[data-testid=child]")).not.toBeNull();
    await waitFor(() => host.textContent?.includes("Test mode") ?? false);

    act(() => button(host, "Lock").click());
    await waitFor(() => host.textContent?.includes("Unlock the dashboard") ?? false);
    expect(posted("/api/admin/lock")).toHaveLength(1);
    expect(dashboard(host)).toBe(false);
  });

  it("marks admin pages noindex while mounted", async () => {
    h.state.adminAccount = false;
    mount();
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).not.toBeNull();
    act(() => root?.unmount());
    root = null;
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).toBeNull();
  });
});
