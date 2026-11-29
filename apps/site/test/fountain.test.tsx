/**
 * The Black Water Fountain homepage stage: the pure decisions (codec, size,
 * opening) and the rendered rest state (the carved title in the sky band, one
 * link per orb at its projected position). Rendered with react-dom/server inside a
 * MemoryRouter, like the hub tests; without a window the stage renders its
 * still rest state.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { FountainStage } from "../src/fountain/FountainStage";
import { titleImage } from "../src/fountain/titles";
import { FountainTitle } from "../src/fountain/FountainTitle";
import {
  ARRIVAL_SECONDS,
  AWAKENING_SECONDS,
  FOUNTAIN_ORBS,
  chooseOpening,
  clipUrl,
  NO_SELECTION,
  activeOrb,
  isTapPointer,
  pickFormat,
  pickSize,
  posterUrl,
  selectOrb,
  tapAction,
  type OrbEvent,
} from "../src/fountain/fountain";

const repoRoot = path.resolve(__dirname, "..", "..", "..");

describe("fountain — media decisions", () => {
  it("prefers VP9 WebM, falls back to H.264 MP4, else nothing", () => {
    expect(pickFormat((t) => (t.includes("webm") ? "probably" : "maybe"))).toBe("webm");
    expect(pickFormat((t) => (t.includes("mp4") ? "maybe" : ""))).toBe("mp4");
    expect(pickFormat(() => "")).toBeNull();
  });

  it("uses 1080p only for large frames, capping the DPR at 2", () => {
    expect(pickSize(1600, 1)).toBe("1080");
    expect(pickSize(1280, 1.5)).toBe("1080");
    expect(pickSize(1000, 1)).toBe("540");
    // A portrait phone: frame 150% of a 390px viewport at DPR 3 -> capped -> 1170.
    expect(pickSize(585, 3)).toBe("540");
  });

  it("builds clip and poster URLs under the base path", () => {
    expect(clipUrl("/", "awakening", "webm", "1080")).toBe("/fountain/awakening-1080.webm");
    expect(clipUrl("/", "loop", "webm", "540")).toBe("/fountain/loop-540.webm");
    expect(clipUrl("/x/", "loop", "mp4", "1080")).toBe("/x/fountain/loop-720.mp4");
    expect(posterUrl("/", "1080")).toBe("/fountain/poster-1920.jpg");
    expect(posterUrl("/", "540")).toBe("/fountain/poster-960.jpg");
  });

  it("plays the awakening once per session, else the loop", () => {
    const base = { format: "webm" as const, reducedMotion: false, saveData: false };
    expect(chooseOpening({ ...base, seen: false })).toBe("awakening");
    expect(chooseOpening({ ...base, seen: true })).toBe("loop");
  });

  it("opens on the still for reduced motion, Save-Data, 2G and no codec", () => {
    const base = { format: "webm" as const, reducedMotion: false, saveData: false, seen: false };
    expect(chooseOpening({ ...base, reducedMotion: true })).toBe("still");
    expect(chooseOpening({ ...base, saveData: true })).toBe("still");
    expect(chooseOpening({ ...base, effectiveType: "2g" })).toBe("still");
    expect(chooseOpening({ ...base, effectiveType: "4g" })).toBe("awakening");
    expect(chooseOpening({ ...base, format: null })).toBe("still");
  });

  it("ships every file the stage can ask for", () => {
    for (const file of [
      "awakening-1080.webm",
      "awakening-540.webm",
      "awakening-720.mp4",
      "loop-1080.webm",
      "loop-540.webm",
      "loop-720.mp4",
      "poster-1920.jpg",
      "poster-960.jpg",
    ]) {
      const p = path.join(repoRoot, "public", "fountain", file);
      expect(fs.existsSync(p), file).toBe(true);
      // Workers static assets cap a file at 25 MiB.
      expect(fs.statSync(p).size, file).toBeLessThan(25 * 1024 * 1024);
    }
  });
});

describe("fountain — orbs", () => {
  it("assigns the four orbs to their destinations, left to right", () => {
    expect(FOUNTAIN_ORBS.map((o) => [o.key, o.to])).toEqual([
      ["manga", "/manga"],
      ["shop", "/shop"],
      ["blog", "/blog"],
      ["tcg", "/play"],
    ]);
    const xs = FOUNTAIN_ORBS.map((o) => o.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("keeps the orbs inside the frame and below the branding space", () => {
    for (const o of FOUNTAIN_ORBS) {
      expect(o.x - o.r).toBeGreaterThan(0);
      expect(o.x + o.r).toBeLessThan(1);
      expect(o.y).toBeGreaterThan(0.24);
      expect(o.y).toBeLessThan(1);
    }
  });

  it("reveals the links as the camera settles, before the awakening ends", () => {
    expect(ARRIVAL_SECONDS).toBeLessThan(AWAKENING_SECONDS);
  });
});

describe("FountainStage — rest state", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <FountainStage />
    </MemoryRouter>,
  );

  it("renders the still, the title and four orb links, already arrived", () => {
    expect(html).toContain('data-phase="rest"');
    expect(html).toContain('data-arrived="true"');
    // The small still, at normal priority: the prerendered page is the same
    // for a first visit, whose awakening starts from darkness.
    expect(html).toContain("fountain/poster-960.jpg");
    expect(html).not.toContain("poster-1920");
    expect(html).not.toMatch(/fetchPriority="high"|fetchpriority="high"/i);
    expect(html).toContain('<h1 class="bwf-title" data-word="euphoria">');
    expect(html).toContain('alt="Euphoria"');
    for (const [href, label] of [
      ["/manga", "Manga"],
      ["/shop", "Shop"],
      ["/blog", "Blog"],
      ["/play", "Free TCG"],
    ] as const) {
      expect(html).toContain(`href="${href}"`);
      expect(html).toContain(`<span class="bwf-orb__label">${label}</span>`);
    }
    expect((html.match(/class="bwf-orb /g) ?? []).length).toBe(4);
  });

  it("leaves the hover words and the raking light for after the page loads", () => {
    for (const w of ["manga", "shop", "blog", "tcg"]) {
      expect(html).toContain(`bwf-title__word bwf-title__word--${w}`);
      expect(html).not.toContain(`fountain/title/${w}-`);
    }
    expect(html).not.toContain("euphoria-rake-");
    expect(html).toContain("fountain/title/euphoria-glow-1200.jpg");
  });

  it("does not start any video without a browser", () => {
    expect(html).not.toContain("<video");
    expect(html).not.toContain("Skip intro");
  });
});

describe("fountain — the carved header", () => {
  const html = renderToStaticMarkup(<FountainTitle active={null} />);
  const words = ["euphoria", "manga", "shop", "blog", "tcg"] as const;

  it("is one heading named Euphoria, with each orb's word ready beneath it", () => {
    // (React also emits preload <link>s for the heading images ahead of it.)
    expect(html).toContain('<h1 class="bwf-title" data-word="euphoria">');
    expect((html.match(/alt="Euphoria"/g) ?? []).length).toBe(1);
    // The destination words are decoration; the orb links name the places.
    expect((html.match(/<span class="bwf-title__word bwf-title__word--(manga|shop|blog|tcg)" data-shown="false" aria-hidden="true"/g) ?? []).length).toBe(4);
    expect(html).toContain('class="bwf-title__word bwf-title__word--euphoria" data-shown="true"');
    for (const w of words) expect(html).toContain(`fountain/title/${w}-glow-2400.jpg 2400w`);
    expect((html.match(/class="bwf-title__edge"/g) ?? []).length).toBe(4);
  });

  it("shows the active orb's word in EUPHORIA's place, in that orb's colour", () => {
    const shop = renderToStaticMarkup(<FountainTitle active="shop" />);
    expect(shop).toContain('data-word="shop"');
    expect(shop).toContain('class="bwf-title__word bwf-title__word--euphoria" data-shown="false"');
    expect(shop).toContain('bwf-title__word--shop" data-shown="true" aria-hidden="true" style="--orb:#ffc340"');
    expect(shop).toContain("fountain/title/shop-edge-1200.png");
  });

  it("ships every layer, small", () => {
    const files: string[] = [];
    for (const w of words) {
      const layers = w === "euphoria" ? (["glow", "rake-l", "rake-r"] as const) : (["glow", "edge"] as const);
      for (const layer of layers) {
        for (const width of layer === "glow" ? ([1200, 2400] as const) : ([1200] as const)) {
          const url = titleImage("/", w, layer, width);
          files.push(path.basename(url));
          const file = fs.readFileSync(path.join(repoRoot, "public", url));
          const magic = layer === "edge" ? "89504e47" : "ffd8ff";
          expect(file.subarray(0, magic.length / 2).toString("hex"), url).toBe(magic);
          expect(file.length, url).toBeLessThan(200 * 1024);
        }
      }
    }
    expect(fs.readdirSync(path.join(repoRoot, "public", "fountain", "title")).sort()).toEqual(files.sort());
  });

  it("needs no web fonts and no comparison picker any more", () => {
    const css = fs.readFileSync(path.join(repoRoot, "apps", "site", "src", "fountain-title.css"), "utf8");
    expect(css).not.toContain("@font-face");
    expect(css).not.toContain("bwf-typeset");
    expect(fs.existsSync(path.join(repoRoot, "apps", "site", "src", "fonts"))).toBe(false);
  });
});

describe("fountain — one active orb", () => {
  const run = (...events: OrbEvent[]) => events.reduce(selectOrb, NO_SELECTION);

  it("starts with none: the header reads EUPHORIA", () => {
    expect(activeOrb(NO_SELECTION)).toBeNull();
  });

  it("follows the mouse, and falls back to keyboard focus when it leaves", () => {
    expect(activeOrb(run({ type: "hover", key: "manga" }))).toBe("manga");
    expect(activeOrb(run({ type: "hover", key: "manga" }, { type: "unhover", key: "manga" }))).toBeNull();
    const focused = run({ type: "focus", key: "shop" }, { type: "hover", key: "tcg" });
    expect(activeOrb(focused)).toBe("tcg");
    expect(activeOrb(selectOrb(focused, { type: "unhover", key: "tcg" }))).toBe("shop");
    expect(activeOrb(selectOrb(focused, { type: "blur", key: "shop" }))).toBe("tcg");
    // A stale leave from another orb changes nothing.
    expect(activeOrb(selectOrb(focused, { type: "unhover", key: "blog" }))).toBe("tcg");
  });

  it("touch: the first tap reveals, a second on the same orb goes, no time window", () => {
    expect(tapAction(NO_SELECTION, "blog")).toBe("reveal");
    const tapped = run({ type: "tap", key: "blog" });
    expect(activeOrb(tapped)).toBe("blog");
    expect(tapAction(tapped, "blog")).toBe("navigate");
    // A different orb moves the selection instead of navigating.
    expect(tapAction(tapped, "manga")).toBe("reveal");
    expect(activeOrb(selectOrb(tapped, { type: "tap", key: "manga" }))).toBe("manga");
    // A tap on anything else clears it.
    expect(activeOrb(selectOrb(tapped, { type: "clear" }))).toBeNull();
  });

  it("gives the two-tap behaviour to touch and pen, not the mouse or keyboard", () => {
    expect(isTapPointer("touch")).toBe(true);
    expect(isTapPointer("pen")).toBe(true);
    expect(isTapPointer("mouse")).toBe(false);
    expect(isTapPointer(null)).toBe(false);
    expect(isTapPointer("")).toBe(false);
  });
});
