/**
 * @vitest-environment jsdom
 *
 * /account/verify must NOT spend the token on page load (mail scanners
 * prefetch links): only the "Confirm my email" button POSTs it. And only the
 * signed-in account that asked for the link can spend it (the Worker checks).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const fake = vi.hoisted(() => ({
  session: null as null | { access_token: string; user: { id: string; email: string } },
  client: {
    from: () => {
      throw new Error("no table reads expected");
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
    auth: {
      getSession: () => Promise.resolve({ data: { session: fake.session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
}));

const apiMock = vi.hoisted(() => ({
  me: vi.fn(),
  sendVerification: vi.fn(),
  confirmVerification: vi.fn(),
}));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => fake.client }));
vi.mock("../src/platform/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/platform/api")>();
  return { ...actual, api: { ...actual.api, ...apiMock }, apiFetch: vi.fn(() => Promise.resolve({})) };
});

import { ApiError } from "../src/platform/api";
import { AuthProvider } from "../src/platform/auth";
import { AccountVerify } from "../src/platform/account/Verify";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";

const SIGNED_IN = { access_token: "t", user: { id: "11111111-1111-4111-8111-111111111111", email: "reader@example.test" } };

beforeEach(() => {
  apiMock.confirmVerification.mockReset();
  apiMock.me.mockReset();
  apiMock.me.mockReturnValue(new Promise(() => undefined));
  fake.session = SIGNED_IN;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(path: string): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <AccountVerify />
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  await flush();
  return host;
}

const confirmButton = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Confirm my email");

describe("AccountVerify", () => {
  it("does not auto-submit; the button posts the token", async () => {
    apiMock.confirmVerification.mockResolvedValue({ verified: true, email: "reader@example.test" });
    const host = await mount(`/account/verify?token=${TOKEN}`);
    expect(apiMock.confirmVerification).not.toHaveBeenCalled();
    const button = confirmButton(host);
    expect(button).toBeDefined();
    await act(async () => button!.click());
    await flush();
    expect(apiMock.confirmVerification).toHaveBeenCalledWith(TOKEN);
    expect(host.textContent).toContain("Your email is confirmed");
  });

  it("explains an expired or used link (410)", async () => {
    apiMock.confirmVerification.mockRejectedValue(
      new ApiError(410, "invalid_or_expired", "This verification link is invalid or has expired."),
    );
    const host = await mount(`/account/verify?token=${TOKEN}`);
    await act(async () => confirmButton(host)!.click());
    await flush();
    expect(host.textContent).toContain("expired or was already used");
  });

  it("signed out: asks the reader to sign in first, then come back to the same link", async () => {
    fake.session = null;
    const host = await mount(`/account/verify?token=${TOKEN}`);
    expect(confirmButton(host)).toBeUndefined();
    const link = host.querySelector<HTMLAnchorElement>('a[href^="/account/login"]');
    expect(link?.textContent).toContain("Sign in to confirm");
    expect(decodeURIComponent(link!.getAttribute("href")!.split("next=")[1]!)).toBe(`/account/verify?token=${TOKEN}`);
    expect(apiMock.confirmVerification).not.toHaveBeenCalled();
  });

  it("explains a link that belongs to a different account", async () => {
    apiMock.confirmVerification.mockRejectedValue(new ApiError(403, "wrong_account", "different account"));
    const host = await mount(`/account/verify?token=${TOKEN}`);
    expect(host.textContent).toContain("reader@example.test");
    await act(async () => confirmButton(host)!.click());
    await flush();
    expect(host.textContent).toContain("different EUPHORIA account");
    expect(host.querySelector('a[href^="/account/login"]')?.textContent).toContain("different account");
  });

  it("treats a malformed token as an invalid link without calling the API", async () => {
    const host = await mount("/account/verify?token=bad");
    expect(confirmButton(host)).toBeUndefined();
    expect(host.textContent).toContain("expired or was already used");
    expect(apiMock.confirmVerification).not.toHaveBeenCalled();
  });
});
