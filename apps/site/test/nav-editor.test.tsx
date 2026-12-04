/**
 * @vitest-environment jsdom
 *
 * The account menu's "Editor" link (platform/NavAccount.tsx): shown beside
 * Account to an admin account only, before or after its PIN and emailed-code steps, and
 * leading to /admin (which asks for the second factor itself when needed).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const auth = vi.hoisted(() => ({
  state: null as null | { configured: boolean; user: { id: string } | null; me: { admin: { isAdmin: boolean } } | null },
}));
const account = vi.hoisted(() => ({ loadIsAdminAccount: vi.fn<() => Promise<boolean>>() }));

vi.mock("@euphoria/core/supabase-client", () => ({ getSupabaseClient: () => null }));
vi.mock("../src/platform/auth", () => ({ useAuthOptional: () => auth.state }));
vi.mock("../src/platform/account/accountDb", () => account);

import { NavAccount, NavEditor } from "../src/platform/NavAccount";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement;
let userSeq = 0;
beforeEach(() => {
  account.loadIsAdminAccount.mockReset();
  userSeq += 1;
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

async function render(): Promise<HTMLAnchorElement[]> {
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <MemoryRouter>
        <NavEditor className="bw-nav__account" />
        <NavAccount className="bw-nav__account" />
      </MemoryRouter>,
    );
  });
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  return [...host.querySelectorAll("a")];
}

const links = (as: HTMLAnchorElement[]) => as.map((a) => [a.textContent, a.getAttribute("href")]);

describe("the Editor link", () => {
  it("isn't shown when signed out", async () => {
    auth.state = { configured: true, user: null, me: null };
    expect(links(await render())).toEqual([["Sign in", "/account/login"]]);
    expect(account.loadIsAdminAccount).not.toHaveBeenCalled();
  });

  it("isn't shown to a reader's account", async () => {
    auth.state = { configured: true, user: { id: `reader-${userSeq}` }, me: { admin: { isAdmin: false } } };
    account.loadIsAdminAccount.mockResolvedValue(false);
    expect(links(await render())).toEqual([["Account", "/account"]]);
    expect(account.loadIsAdminAccount).toHaveBeenCalledTimes(1);
  });

  it("is shown to an admin account still to unlock (PIN and emailed code), and leads to /admin", async () => {
    auth.state = { configured: true, user: { id: `admin-${userSeq}` }, me: { admin: { isAdmin: false } } };
    account.loadIsAdminAccount.mockResolvedValue(true);
    expect(links(await render())).toEqual([
      ["Editor", "/admin"],
      ["Account", "/account"],
    ]);
  });

  it("is shown at once to a verified admin, without asking again", async () => {
    auth.state = { configured: true, user: { id: `admin-${userSeq}` }, me: { admin: { isAdmin: true } } };
    expect(links(await render())).toEqual([
      ["Editor", "/admin"],
      ["Account", "/account"],
    ]);
    expect(account.loadIsAdminAccount).not.toHaveBeenCalled();
  });

  it("isn't shown when the check fails", async () => {
    auth.state = { configured: true, user: { id: `admin-${userSeq}` }, me: null };
    account.loadIsAdminAccount.mockRejectedValue(new Error("offline"));
    expect(links(await render())).toEqual([["Account", "/account"]]);
  });
});
