import { usePageTitle } from "../usePageTitle";
import { FountainStage } from "../fountain/FountainStage";
import { FountainChrome } from "../layout/Nav";

/**
 * The homepage is the Black Water Fountain and nothing else: the screen is the
 * stage, its four orbs are the way into the universe, and there is nothing to
 * scroll to. Its only other chrome is the menu in the corner (FountainChrome).
 */
export function Home() {
  usePageTitle();
  return (
    <FountainStage>
      <FountainChrome />
    </FountainStage>
  );
}
