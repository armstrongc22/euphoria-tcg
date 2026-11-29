import { InteractiveMap } from "../map/InteractiveMap";
import { usePageTitle } from "../usePageTitle";

/**
 * The Euphoria world map, presented as an atlas plate: the base map with lore
 * markers for every visitor, its title and tools set beside it. The hidden
 * notation/editor tools appear only when unlocked (see StaticMap2D); the 3D
 * flight scene is a lazy chunk loaded only when chosen (see Flight3D).
 */
export function MapPage() {
  usePageTitle("World Map");
  return (
    <div className="eu-atlas">
      <InteractiveMap
        intro={
          <>
            <p className="bw-eyebrow">The known world</p>
            <h1 className="bw-display">World Map</h1>
            <p className="eu-atlas__lede">
              Chart the cities, territories and drowned ruins of the Euphoria worlds. Choose a marker to read its
              lore.
            </p>
          </>
        }
      />
    </div>
  );
}
