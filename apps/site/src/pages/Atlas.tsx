import { NavLink } from "react-router-dom";
import { Atlas3D } from "../atlas/Atlas3D";
import { VintageMap } from "../atlas/VintageMap";
import { usePageTitle } from "../usePageTitle";

/**
 * The world atlas, which replaced /map (the owner, 2026-12-04: "replace /map with /atlas and then give the option to
 * tap over to just the vintage map"). /atlas is the 3D atlas; /atlas/vintage is the vintage map alone. Each is its
 * own address, so either can be linked, and the switch between them is a pair of links.
 */
function AtlasPage({ view }: { view: "3d" | "vintage" }) {
  usePageTitle(view === "3d" ? "World Atlas" : "Vintage Map");
  return (
    <div className="bw-atlas" data-view={view}>
      <div className="bw-atlas__bar">
        <h1 className="bw-atlas__title">World Atlas</h1>
        <nav className="bw-atlas__views" aria-label="Atlas views">
          <NavLink to="/atlas" end className="bw-atlas__view">
            3D atlas
          </NavLink>
          <NavLink to="/atlas/vintage" className="bw-atlas__view">
            Vintage map
          </NavLink>
        </nav>
      </div>
      <div className="bw-atlas__stage">{view === "3d" ? <Atlas3D /> : <VintageMap />}</div>
    </div>
  );
}

export function Atlas3DPage() {
  return <AtlasPage view="3d" />;
}

export function VintageMapPage() {
  return <AtlasPage view="vintage" />;
}
