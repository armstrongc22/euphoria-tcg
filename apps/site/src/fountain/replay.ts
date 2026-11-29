/**
 * "Replay the awakening" (in the menu): the menu asks for a replay with a
 * one-use token in sessionStorage and the same token in the navigation's
 * state; the stage plays the awakening only if both match, then spends the
 * token. Reloading the page afterwards (which keeps the navigation state) opens
 * on the living fountain again instead of replaying.
 */
const REPLAY_KEY = "eu-fountain-replay";

export interface ReplayState {
  readonly replayAwakening?: string;
}

/** Ask for a replay; returns the navigation state to send with it. */
export function requestReplay(now: number = Date.now()): ReplayState {
  const token = String(now);
  try {
    window.sessionStorage.setItem(REPLAY_KEY, token);
  } catch {
    // Storage blocked: the token in the navigation state is enough.
  }
  return { replayAwakening: token };
}

/** Is this the replay that was asked for? Spends the token. */
export function consumeReplay(token: string | undefined): boolean {
  if (token === undefined) return false;
  try {
    const stored = window.sessionStorage.getItem(REPLAY_KEY);
    window.sessionStorage.removeItem(REPLAY_KEY);
    return stored === token;
  } catch {
    return true;
  }
}
