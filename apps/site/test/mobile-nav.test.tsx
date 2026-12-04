/**
 * @vitest-environment jsdom
 *
 * The menu sheet carries the FULL site navigation and is PORTALED to <body>
 * (a backdrop-filter on the bar would otherwise make it the containing block
 * for the fixed sheet and clip it). Interactive: a real React root, driven by
 * clicks and keys.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { Nav } from "../src/layout/Nav";
import { VERTICALS } from "../src/layout/siteLinks";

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

function mountNav(path = "/atlas"): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Nav />
      </MemoryRouter>,
    );
  });
  return host;
}

const menuButton = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".bw-nav__menu")!;
const openSheet = (host: HTMLElement): void => {
  act(() => menuButton(host).click());
};
const sheetLinks = (): Array<[string | null, string | null]> =>
  [...document.body.querySelectorAll(".bw-sheet a")].map((a) => [a.getAttribute("href"), a.textContent]);

describe("menu sheet", () => {
  it("opens with the FULL navigation, portaled outside the header", () => {
    const host = mountNav();
    expect(document.body.querySelector(".bw-sheet-backdrop")).toBeNull();
    openSheet(host);
    expect(document.body.querySelector(".bw-sheet-backdrop")).not.toBeNull();
    expect(host.querySelector(".bw-sheet-backdrop")).toBeNull();

    const links = sheetLinks();
    // The four verticals first, in the fountain's order…
    const verticals = [...document.body.querySelectorAll(".bw-sheet__vertical")].map((a) => a.getAttribute("href"));
    expect(verticals).toEqual(VERTICALS.map((v) => v.to));
    // …then the quieter destinations, the Founder List and the way home.
    expect(links).toContainEqual(["/cards", "Cards"]);
    expect(links).toContainEqual(["/atlas", "World"]);
    expect(links).toContainEqual(["/manga#kickstarter", "Founder List"]);
    expect(links).toContainEqual(["/", "Return to the fountain"]);
  });

  it("moves focus into the sheet, marks the current page, and closes via the backdrop", () => {
    const host = mountNav();
    openSheet(host);
    expect(document.activeElement?.closest(".bw-sheet")).not.toBeNull();
    const world = [...document.body.querySelectorAll(".bw-sheet__minor")].find((a) => a.textContent === "World")!;
    expect(world.getAttribute("aria-current")).toBe("page");
    act(() => {
      (document.body.querySelector(".bw-sheet-backdrop") as HTMLElement).click();
    });
    expect(document.body.querySelector(".bw-sheet-backdrop")).toBeNull();
    expect(menuButton(host).getAttribute("aria-expanded")).toBe("false");
  });

  it("closes from its Close button and on Escape, handing focus back to Menu", () => {
    const host = mountNav();
    openSheet(host);
    expect(menuButton(host).getAttribute("aria-expanded")).toBe("true");
    act(() => (document.body.querySelector(".bw-sheet__close") as HTMLButtonElement).click());
    expect(document.body.querySelector(".bw-sheet")).toBeNull();
    expect(document.activeElement).toBe(menuButton(host));

    openSheet(host);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.body.querySelector(".bw-sheet")).toBeNull();
    expect(document.activeElement).toBe(menuButton(host));
  });
});
