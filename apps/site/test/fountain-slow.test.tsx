/**
 * @vitest-environment jsdom
 *
 * Slow connections: a first visit is never left in darkness while the
 * awakening downloads. The pure decisions (downloadTooSlow, smallerAwakening) and the stage driven by a download whose pace the test
 * controls, with fake timers for the clock.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { FountainStage } from "../src/fountain/FountainStage";
import {
  CLIP_BYTES,
  INTRO_BUDGET_MS,
  INTRO_PROBE_MS,
  clipBytes,
  downloadTooSlow,
  smallerAwakening,
} from "../src/fountain/fountain";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MB = 1_000_000;

describe("clip sizes", () => {
  it("match the files the site serves", () => {
    const dir = path.resolve(__dirname, "..", "..", "..", "public", "fountain");
    for (const [name, bytes] of Object.entries(CLIP_BYTES)) {
      expect(statSync(path.join(dir, name)).size, name).toBe(bytes);
    }
  });
});

describe("downloadTooSlow (the download's own pace)", () => {
  const total = 3_683_697;
  it("waits for the probe before judging", () => {
    expect(downloadTooSlow(INTRO_PROBE_MS - 1, 0, total)).toBe(false);
  });
  it("projects the finish from the pace so far", () => {
    // 1 MB in 2 s: the rest needs another ~5.4 s, past the 6 s budget.
    expect(downloadTooSlow(2000, 1 * MB, total)).toBe(true);
    // 2 MB in 2 s: done at ~3.7 s.
    expect(downloadTooSlow(2000, 2 * MB, total)).toBe(false);
  });
  it("treats nothing received as too slow, and a finished download as not", () => {
    expect(downloadTooSlow(2000, 0, total)).toBe(true);
    expect(downloadTooSlow(9000, total, total)).toBe(false);
  });
});

describe("smallerAwakening (a slow 1080p download)", () => {
  it("switches to 540p when that would arrive within a fresh budget", () => {
    expect(smallerAwakening("webm", "1080", 2000, 2 * MB)).toBe("540"); // 1 MB/s: 3.7 s
  });
  it("doesn't when 540p would be too slow too, or there is no smaller clip", () => {
    expect(smallerAwakening("webm", "1080", 2000, 0.5 * MB)).toBeNull(); // 14.7 s
    expect(smallerAwakening("webm", "540", 2000, 2 * MB)).toBeNull();
    expect(smallerAwakening("mp4", "1080", 2000, 9 * MB)).toBeNull();
    expect(smallerAwakening("webm", "1080", 2000, 0)).toBeNull();
  });
});

/* ---- the stage ------------------------------------------------------------------ */

interface Clip {
  url: string;
  send: (bytes: number) => void;
  end: () => void;
  fail: () => void;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let clips: Clip[] = [];
let events: Array<[string, Record<string, unknown>]> = [];
let played = 0;

/** A fetch whose response body arrives only as the test sends it. */
function fakeFetch(url: string): Promise<unknown> {
  const waiting: Array<(r: { done: boolean; value?: Uint8Array }) => void> = [];
  const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
  const push = (r: { done: boolean; value?: Uint8Array }) => {
    const w = waiting.shift();
    if (w) w(r);
    else queued.push(r);
  };
  let failed = false;
  const rejecters: Array<(e: Error) => void> = [];
  clips.push({
    url,
    send: (n) => push({ done: false, value: new Uint8Array(n) }),
    end: () => push({ done: true }),
    fail: () => {
      failed = true;
      for (const r of rejecters.splice(0)) r(new Error("network"));
    },
  });
  const reader = {
    read: () =>
      new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
        if (failed) return reject(new Error("network"));
        const q = queued.shift();
        if (q) resolve(q);
        else {
          waiting.push(resolve);
          rejecters.push(reject);
        }
      }),
  };
  return Promise.resolve({ ok: true, status: 200, body: { getReader: () => reader } });
}

function setConnection(conn: object | undefined): void {
  Object.defineProperty(navigator, "connection", { value: conn, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
  clips = [];
  events = [];
  played = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  (window as { gtag?: unknown }).gtag = (_kind: string, name: string, params: Record<string, unknown>) => {
    events.push([name, params]);
  };
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((t: string) =>
    t.includes("webm") ? "probably" : "",
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => {
    played += 1;
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  URL.createObjectURL = vi.fn(() => `blob:clip-${clips.length}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setConnection(undefined);
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
  delete (window as { gtag?: unknown }).gtag;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mount(): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <FountainStage />
      </MemoryRouter>,
    );
  });
}

const stage = () => host!.querySelector<HTMLElement>(".bwf-stage")!;
const buttons = () => [...host!.querySelectorAll<HTMLButtonElement>(".bwf-control")].map((b) => b.textContent);
const button = (text: string) =>
  [...host!.querySelectorAll<HTMLButtonElement>(".bwf-control")].find((b) => b.textContent === text)!;
const awakeningClips = () => clips.filter((c) => c.url.includes("awakening"));

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}
async function tick(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
}

describe("FountainStage on a slow connection", () => {
  it("plays the awakening when it arrives in time", async () => {
    mount();
    expect(stage().dataset.phase).toBe("waiting");
    const [clip] = awakeningClips();
    expect(clip!.url).toContain("awakening-540.webm");
    clip!.send(clipBytes("awakening", "webm", "540"));
    await flush();
    clip!.end();
    await flush();
    expect(stage().dataset.phase).toBe("intro");
    expect(events.some(([n]) => n === "awakening_fallback")).toBe(false);
  });

  it("goes to the still with the orbs, and offers the awakening, when the download is too slow", async () => {
    mount();
    const [clip] = awakeningClips();
    clip!.send(400_000); // 0.4 MB in the probe's 2 s: ~18 s in all
    await flush();
    await tick(INTRO_PROBE_MS + 250);
    expect(stage().dataset.phase).toBe("rest");
    expect(stage().dataset.arrived).toBe("true");
    expect(stage().dataset.ambient).toBe("paused");
    expect(buttons()).toEqual(["Play the awakening", "Play"]);
    expect(events).toContainEqual(["awakening_fallback", { reason: "slow_download" }]);
    // The loop isn't fetched: the still stays until Play is pressed.
    expect(clips.filter((c) => c.url.includes("loop"))).toHaveLength(0);

    // The download carried on. Asked for, the awakening is waited for however
    // long it takes, with the picture and the orbs still up, and its progress shown.
    act(() => button("Play the awakening").click());
    expect(events).toContainEqual(["awakening_request", { ready: false }]);
    await tick(20_000);
    expect(stage().dataset.phase).toBe("rest");
    expect(stage().dataset.arrived).toBe("true");
    const preparing = host!.querySelector<HTMLButtonElement>(".bwf-control")!;
    expect(preparing.textContent).toBe("Preparing the awakening · 10%");
    expect(preparing.disabled).toBe(true);
    clip!.send(1_000_000);
    await flush();
    await tick(250);
    expect(preparing.textContent).toBe("Preparing the awakening · 38%");
    clip!.send(clipBytes("awakening", "webm", "540"));
    await flush();
    clip!.end();
    await flush();
    expect(stage().dataset.phase).toBe("intro");
    expect(stage().dataset.arrived).toBe("false");
    expect(buttons()).toEqual(["Skip"]);
    expect(awakeningClips()).toHaveLength(1); // not downloaded twice
    expect(played).toBeGreaterThan(0);
  });

  it("gives up when a download that started well stalls", async () => {
    mount();
    const [clip] = awakeningClips();
    clip!.send(2_000_000);
    await flush();
    await tick(INTRO_PROBE_MS + 250);
    expect(stage().dataset.phase).toBe("waiting");
    // Nothing more arrives; the projection worsens past the budget.
    await tick(2_000);
    expect(stage().dataset.phase).toBe("rest");
    expect(buttons()).toContain("Play the awakening");
  });

  it("switches a slow 1080p awakening to 540p rather than giving up", async () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    mount();
    const [big] = awakeningClips();
    expect(big!.url).toContain("awakening-1080.webm");
    big!.send(2_000_000); // 1 MB/s: 1080p needs ~14 s, 540p ~3.7 s
    await flush();
    await tick(INTRO_PROBE_MS + 250);
    expect(stage().dataset.phase).toBe("waiting");
    const small = awakeningClips()[1];
    expect(small!.url).toContain("awakening-540.webm");
    small!.send(clipBytes("awakening", "webm", "540"));
    await flush();
    small!.end();
    await flush();
    expect(stage().dataset.phase).toBe("intro");
    expect(events).toContainEqual(["awakening_start", { replay: false, size: "540" }]);
    // The still keeps the frame's size; only the clips are smaller.
    expect(host!.querySelector("img.bwf-layer--still")!.getAttribute("src")).toContain("poster-1920");
  });

  it("ignores the browser's bandwidth estimate (it can be wrong at the start of a session)", async () => {
    setConnection({ downlink: 1.45, effectiveType: "4g" });
    mount();
    expect(stage().dataset.phase).toBe("waiting");
    expect(awakeningClips()).toHaveLength(1);
  });

  it("opens on the still, without downloading, on a 2G connection, and offers the awakening", async () => {
    setConnection({ effectiveType: "2g" });
    mount();
    expect(stage().dataset.phase).toBe("rest");
    expect(buttons()).toEqual(["Play the awakening", "Play"]);
    expect(awakeningClips()).toHaveLength(0);
    expect(events).toContainEqual(["fountain_open", { opening: "still", reason: "slow_network" }]);
    act(() => button("Play the awakening").click());
    expect(stage().dataset.phase).toBe("rest");
    expect(buttons()[0]).toBe("Preparing the awakening · 0%");
    expect(awakeningClips()).toHaveLength(1);
    // Asked for, it isn't judged slow: it plays when it arrives.
    await tick(30_000);
    expect(stage().dataset.phase).toBe("rest");
    const [clip] = awakeningClips();
    clip!.send(clipBytes("awakening", "webm", "540"));
    await flush();
    clip!.end();
    await flush();
    expect(stage().dataset.phase).toBe("intro");
  });

  it("plays at once when asked for after it has already downloaded", async () => {
    mount();
    act(() => button("Skip").click());
    const [clip] = awakeningClips();
    clip!.send(clipBytes("awakening", "webm", "540"));
    await flush();
    clip!.end();
    await flush();
    expect(stage().dataset.phase).toBe("rest"); // skipped: it doesn't start by itself
    act(() => button("Play the awakening").click());
    await flush();
    expect(events).toContainEqual(["awakening_request", { ready: true }]);
    expect(stage().dataset.phase).toBe("intro");
  });

  it("drops the offer if the download fails", async () => {
    mount();
    act(() => button("Skip").click());
    expect(buttons()).toContain("Play the awakening");
    // The connection drops mid-download.
    const [clip] = awakeningClips();
    clip!.send(10);
    await flush();
    clip!.fail();
    await flush();
    expect(buttons()).toEqual(["Pause"]);
  });

  it("offers the awakening again when Skip is pressed before it arrived", async () => {
    mount();
    act(() => button("Skip").click());
    expect(stage().dataset.phase).toBe("rest");
    expect(buttons()).toEqual(["Play the awakening", "Pause"]);
  });
});
