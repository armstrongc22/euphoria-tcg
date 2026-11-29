/**
 * "Replay the awakening" (fountain/replay.ts) and the analytics' opening
 * reasons (fountain/fountain.ts openingReason).
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeReplay, requestReplay } from "../src/fountain/replay";
import { chooseOpening, openingReason, type OpeningInput } from "../src/fountain/fountain";

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("replay token", () => {
  it("plays once for the token that was asked for", () => {
    const state = requestReplay(1234);
    expect(state.replayAwakening).toBe("1234");
    expect(consumeReplay(state.replayAwakening)).toBe(true);
    // Reloading the page keeps the navigation state but the token is spent.
    expect(consumeReplay(state.replayAwakening)).toBe(false);
  });

  it("ignores a stale or foreign token, and a visit with none", () => {
    requestReplay(1);
    expect(consumeReplay("999")).toBe(false);
    expect(consumeReplay(undefined)).toBe(false);
  });

  it("still replays when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(consumeReplay("5")).toBe(true);
  });
});

describe("opening reason", () => {
  const base: OpeningInput = { format: "webm", reducedMotion: false, saveData: false, effectiveType: "4g", seen: false };
  const cases: Array<[Partial<OpeningInput>, string]> = [
    [{}, "first_visit"],
    [{ seen: true }, "seen"],
    [{ reducedMotion: true }, "reduced_motion"],
    [{ saveData: true }, "save_data"],
    [{ effectiveType: "2g" }, "slow_network"],
    [{ effectiveType: "slow-2g" }, "slow_network"],
    [{ format: null }, "no_video"],
  ];
  it.each(cases)("%j → %s, consistent with the opening chosen", (patch, reason) => {
    const input = { ...base, ...patch };
    expect(openingReason(input)).toBe(reason);
    const opening = chooseOpening(input);
    if (reason === "first_visit") expect(opening).toBe("awakening");
    else if (reason === "seen") expect(opening).toBe("loop");
    else expect(opening).toBe("still");
  });
});
