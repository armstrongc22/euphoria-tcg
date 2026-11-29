/**
 * @vitest-environment jsdom
 *
 * The fountain's orbs as the site's navigation, driven like a browser would:
 * a mouse hovering and clicking, a keyboard tabbing and pressing Enter/Space,
 * a finger tapping (pointerdown, then the click the browser synthesises). One
 * active orb drives the header word, the orb's light and its ring.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { FountainStage } from "../src/fountain/FountainStage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Elsewhere() {
  return <p id="elsewhere">{useLocation().pathname}</p>;
}

function mount(): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<FountainStage />} />
          <Route path="*" element={<Elsewhere />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return host;
}

const orb = (key: string) => host!.querySelector<HTMLAnchorElement>(`.bwf-orb--${key}`)!;
const word = () => host!.querySelector(".bwf-title")?.getAttribute("data-word");
const activeOrbs = () =>
  [...host!.querySelectorAll('.bwf-orb[data-active="true"]')].map((a) => a.className.split("--")[1]);
const lit = () =>
  [...new Set([...host!.querySelectorAll('.bwf-light > [data-shown="true"]')].map((l) => (l as HTMLElement).style.getPropertyValue("--orb")))];
const navigatedTo = () => host!.querySelector("#elsewhere")?.textContent ?? null;

/** A pointer event of the given type (jsdom may lack PointerEvent). */
function pointer(target: Element, type: string, pointerType: string, related: Element | null = null) {
  const Ctor = (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  const e = new Ctor(type, { bubbles: true, cancelable: true, relatedTarget: related });
  if (!("pointerType" in e) || (e as PointerEvent).pointerType !== pointerType) {
    Object.defineProperty(e, "pointerType", { value: pointerType });
  }
  act(() => {
    target.dispatchEvent(e);
  });
}
const hover = (el: Element) => pointer(el, "pointerover", "mouse", document.body);
const unhover = (el: Element) => pointer(el, "pointerout", "mouse", document.body);
function tap(el: Element) {
  pointer(el, "pointerdown", "touch");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });
}
function key(el: Element, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }));
  });
}

describe("fountain orbs — mouse", () => {
  it("hover reveals the orb's word and light; leaving restores EUPHORIA", () => {
    mount();
    expect(word()).toBe("euphoria");
    hover(orb("manga"));
    expect(word()).toBe("manga");
    expect(activeOrbs()).toEqual(["manga"]);
    expect(lit()).toEqual(["#ff3b2f"]);
    unhover(orb("manga"));
    expect(word()).toBe("euphoria");
    expect(activeOrbs()).toEqual([]);
    expect(lit()).toEqual([]);
  });

  it("a click goes straight to the destination", () => {
    mount();
    hover(orb("blog"));
    pointer(orb("blog"), "pointerdown", "mouse");
    act(() => orb("blog").click());
    expect(navigatedTo()).toBe("/blog");
  });
});

describe("fountain orbs — touch", () => {
  it("first tap reveals, second tap on the same orb navigates", () => {
    mount();
    tap(orb("shop"));
    expect(navigatedTo()).toBeNull();
    expect(word()).toBe("shop");
    expect(activeOrbs()).toEqual(["shop"]);
    expect(host!.querySelector(".bwf-announce")?.textContent).toBe("Shop. Tap again to open.");
    tap(orb("shop"));
    expect(navigatedTo()).toBe("/shop");
  });

  it("a tap on another orb moves the selection instead of navigating", () => {
    mount();
    tap(orb("manga"));
    tap(orb("tcg"));
    expect(navigatedTo()).toBeNull();
    expect(word()).toBe("tcg");
    tap(orb("tcg"));
    expect(navigatedTo()).toBe("/play");
  });

  it("a tap on empty space clears the selection", () => {
    mount();
    tap(orb("blog"));
    pointer(host!.querySelector(".bwf-frame")!, "pointerdown", "touch");
    expect(word()).toBe("euphoria");
    expect(activeOrbs()).toEqual([]);
    // ...so the next tap on the orb reveals again rather than navigating.
    tap(orb("blog"));
    expect(navigatedTo()).toBeNull();
  });

  it("touch never counts as hover (no synthetic-hover reveal)", () => {
    mount();
    pointer(orb("manga"), "pointerover", "touch", document.body);
    expect(word()).toBe("euphoria");
  });
});

describe("fountain orbs — keyboard", () => {
  // Browsers mark keyboard focus :focus-visible and the focus a click or tap
  // leaves behind not; jsdom does neither, so say which one each test means.
  const realMatches = Element.prototype.matches;
  let keyboardFocus = true;
  beforeEach(() => {
    keyboardFocus = true;
    Element.prototype.matches = function (this: Element, selector: string) {
      if (selector === ":focus-visible") return keyboardFocus && document.activeElement === this;
      return realMatches.call(this, selector);
    };
  });
  afterEach(() => {
    Element.prototype.matches = realMatches;
  });

  it("focus reveals; Enter and Space both go", () => {
    mount();
    act(() => orb("manga").focus());
    expect(word()).toBe("manga");
    // A mouse passing over another orb wins while it is there...
    hover(orb("shop"));
    expect(word()).toBe("shop");
    // ...and leaving falls back to the focused orb.
    unhover(orb("shop"));
    expect(word()).toBe("manga");
    key(orb("manga"), " ");
    expect(navigatedTo()).toBe("/manga");
  });

  it("Enter follows the link without a reveal step", () => {
    mount();
    act(() => orb("tcg").focus());
    // A keyboard-activated click carries no pointer press.
    act(() => orb("tcg").click());
    expect(navigatedTo()).toBe("/play");
  });

  it("blur restores EUPHORIA", () => {
    mount();
    act(() => orb("blog").focus());
    expect(word()).toBe("blog");
    act(() => orb("blog").blur());
    expect(word()).toBe("euphoria");
  });

  it("the focus a click or tap leaves behind holds nothing", () => {
    mount();
    keyboardFocus = false;
    act(() => orb("blog").focus());
    expect(word()).toBe("euphoria");
  });
});
