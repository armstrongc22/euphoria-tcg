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
import {
  DEFAULT_TITLE,
  TITLE_TREATMENTS,
  isTitleKey,
  pickTitle,
  showTitlePicker,
  titleImage,
} from "../src/fountain/titles";
import { FountainTitle } from "../src/fountain/FountainTitle";
import {
  ARRIVAL_SECONDS,
  AWAKENING_SECONDS,
  FOUNTAIN_ORBS,
  chooseOpening,
  clipUrl,
  pickFormat,
  pickSize,
  posterUrl,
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
    expect(html).toContain("fountain/poster-1920.jpg");
    expect(html).toContain(`<h1 class="bwf-title bwf-title--${DEFAULT_TITLE}">`);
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

  it("does not start any video without a browser", () => {
    expect(html).not.toContain("<video");
    expect(html).not.toContain("Skip intro");
  });
});

describe("fountain — the carved title", () => {
  it("offers the four carved typefaces under comparison", () => {
    expect(TITLE_TREATMENTS.map((t) => t.label)).toEqual([
      "Marcellus SC",
      "Cinzel Decorative",
      "Cormorant Garamond",
      "Almendra SC",
    ]);
    expect(isTitleKey(DEFAULT_TITLE)).toBe(true);
  });

  it("selects by ?title=, then the remembered choice, then the default", () => {
    expect(pickTitle("?title=cinzel", "almendra")).toBe("cinzel");
    expect(pickTitle("?title=nope", "almendra")).toBe("almendra");
    expect(pickTitle("", "nope")).toBe(DEFAULT_TITLE);
    expect(pickTitle("", null)).toBe(DEFAULT_TITLE);
  });

  it("shows the picker on the dev server or with ?titles only", () => {
    expect(showTitlePicker("", true)).toBe(true);
    expect(showTitlePicker("?titles", false)).toBe(true);
    expect(showTitlePicker("?title=cinzel", false)).toBe(false);
    expect(showTitlePicker("", false)).toBe(false);
  });

  it("is one heading image read as the word; the light layers are hidden", () => {
    for (const t of TITLE_TREATMENTS) {
      const html = renderToStaticMarkup(<FountainTitle treatment={t.key} />);
      // (React also emits a preload <link> for the heading image ahead of it.)
      expect(html).toContain(`<h1 class="bwf-title bwf-title--${t.key}">`);
      expect((html.match(/<img /g) ?? []).length).toBe(3);
      expect((html.match(/alt="Euphoria"/g) ?? []).length).toBe(1);
      expect((html.match(/alt="" aria-hidden="true"/g) ?? []).length).toBe(2);
      expect(html).toContain(`${t.key}-glow-1200.jpg 1200w`);
      expect(html).toContain(`${t.key}-glow-2400.jpg 2400w`);
    }
  });

  it("ships every layer of every treatment as a small JPEG", () => {
    for (const t of TITLE_TREATMENTS) {
      for (const [layer, width] of [
        ["glow", 2400],
        ["glow", 1200],
        ["rake-l", 1200],
        ["rake-r", 1200],
      ] as const) {
        const url = titleImage("/", t.key, layer, width);
        const file = fs.readFileSync(path.join(repoRoot, "public", url));
        expect(file.subarray(0, 3).toString("hex"), url).toBe("ffd8ff");
        expect(file.length, url).toBeLessThan(600 * 1024);
      }
    }
  });

  it("needs no web fonts any more", () => {
    const css = fs.readFileSync(path.join(repoRoot, "apps", "site", "src", "fountain-title.css"), "utf8");
    expect(css).not.toContain("@font-face");
    expect(fs.existsSync(path.join(repoRoot, "apps", "site", "src", "fonts"))).toBe(false);
  });
});
