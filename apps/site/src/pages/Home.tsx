import { useLocation } from "react-router-dom";
import { usePageTitle } from "../usePageTitle";
import { FountainStage } from "../fountain/FountainStage";
import { consumeReplay, type ReplayState } from "../fountain/replay";
import { FountainChrome } from "../layout/Nav";

/**
 * The homepage is the Black Water Fountain and nothing else: the screen is the
 * stage, its four orbs are the way into the universe, and there is nothing to
 * scroll to. Its only other chrome is the menu in the corner (FountainChrome).
 */
export function Home() {
  usePageTitle();
  // "Replay the awakening" from the menu arrives as a token in the navigation
  // state; a new token remounts the stage, which then plays from the dark.
  const token = (useLocation().state as ReplayState | null)?.replayAwakening;
  return (
    <FountainStage key={token ?? "visit"} replay={consumeOnce(token)}>
      <FountainChrome />
    </FountainStage>
  );
}

/** Spend each replay token once, even when React renders Home more than once. */
const decided = new Map<string, boolean>();
function consumeOnce(token: string | undefined): boolean {
  if (token === undefined) return false;
  if (!decided.has(token)) decided.set(token, consumeReplay(token));
  return decided.get(token) === true;
}
