/**
 * @vitest-environment jsdom
 *
 * Email verification only gates subscribing. While the Worker has no email
 * sender (`emailVerificationAvailable: false`), the account page shows no
 * verification panel or "check your inbox" line, and while Premium is off the
 * sign-up page doesn't promise a verification email.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "../src/platform/types";

const state = vi.hoisted(() => ({
  me: null as unknown,
  settings: {} as Record<string, unknown>,
  signedIn: true,
}));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => null }));
vi.mock("../src/platform/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/auth")>()),
  useAuth: () => ({
    ready: true,
    configured: true,
    session: null,
    user: state.signedIn ? { id: "u1", email: "reader@example.test" } : null,
    me: state.signedIn ? state.me : null,
    meError: null,
    meErrorCode: null,
    meLoading: false,
    refreshMe: () => Promise.resolve(state.me),
    signOut: () => Promise.resolve(),
  }),
}));
vi.mock("../src/platform/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/settings")>()),
  loadPublicSettings: () => Promise.resolve(state.settings),
  usePublicSettings: () => ({ settings: state.settings, loaded: true }),
  useSupportEmail: () => null,
}));
vi.mock("../src/platform/account/accountDb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/account/accountDb")>()),
  loadBookmarks: () => Promise.resolve([]),
  loadInvoices: () => Promise.resolve([]),
  loadIsAdminAccount: () => Promise.resolve(false),
  loadReaderPrefs: () => Promise.resolve({ display_name: "Reader", notify_new_chapters: false, notify_news: false }),
  loadRecentProgress: () => Promise.resolve([]),
}));

import { AccountHome } from "../src/platform/account/Account";
import { AccountSignup } from "../src/platform/account/Signup";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The account page's own API calls (billing, invoices): answered empty, never sent.
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const me = (over: Partial<Me> = {}): Me => ({
  user: { id: "u1", email: "reader@example.test" },
  emailVerified: false,
  admin: { isAdmin: false, aal: "aal1" },
  premium: { active: false, source: null, subscription: null },
  billing: { checkoutEnabled: false, livemode: false, hasCustomer: false },
  ...over,
});

async function render(path: string, element: ReactElement): Promise<HTMLDivElement> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // A plain router: neither page needs loaders, and the account page rewrites its own URL on open.
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={path.split("?")[0]!} element={element} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  return host;
}

describe("email verification while it can't be sent", () => {
  it("account page: no verification panel or inbox line without an email sender", async () => {
    state.signedIn = true;
    state.me = me({ emailVerificationAvailable: false });
    const el = await render("/account?welcome=1", <AccountHome />);
    expect(el.textContent).toContain("Welcome to EUPHORIA!");
    expect(el.textContent).not.toContain("Email verification");
    expect(el.textContent).not.toContain("Check your inbox");
  });

  it("account page: the panel and the inbox line are there when email can be sent", async () => {
    state.signedIn = true;
    state.me = me({ emailVerificationAvailable: true });
    const el = await render("/account?welcome=1", <AccountHome />);
    expect(el.textContent).toContain("Email verification");
    expect(el.textContent).toContain("Check your inbox");
  });

  it("sign-up page: promises a verification email only while Premium is on", async () => {
    state.signedIn = false;
    state.settings = { premium_enabled: false };
    let el = await render("/account/signup", <AccountSignup />);
    expect(el.textContent).toContain("The Founder List is separate");
    expect(el.textContent).not.toContain("We'll email you a link");
    act(() => root?.unmount());
    host?.remove();

    state.settings = { premium_enabled: true };
    el = await render("/account/signup", <AccountSignup />);
    expect(el.textContent).toContain("We'll email you a link to verify your address.");
  });
});
