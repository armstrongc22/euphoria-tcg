import { StrictMode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import "./pageStyles";
import { router } from "./router";
import "./fx-tokens.css";
import "./styles.css";
import "./shop.css";
import "./fountain.css";
import "./fountain-title.css";
// The design system last: it re-points the legacy tokens and owns the chrome.
import "./design/tokens.css";
import "./design/base.css";
import "./design/chrome.css";

const rootEl = document.getElementById("root");
if (rootEl === null) {
  throw new Error("#root mount point missing from index.html");
}

/**
 * The page arrives prerendered (scripts/prerender.ts) and the app renders over
 * it; React replaces the static markup on its first commit. Once it has, drop
 * the marker that kept a first visit's prerendered fountain hidden (index.html).
 */
function Mounted(): null {
  useLayoutEffect(() => {
    rootEl?.removeAttribute("data-prerendered");
  }, []);
  return null;
}

/**
 * Most pages load on demand (routes.tsx). Render only once the router has the
 * current page's code, so the prerendered page stays on screen until the app
 * can show the same page, never a blank frame in between.
 */
function routerReady(): Promise<void> {
  if (router.state.initialized) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = router.subscribe((state) => {
      if (!state.initialized) return;
      unsubscribe();
      resolve();
    });
  });
}

void routerReady().then(() => {
  createRoot(rootEl).render(
    <StrictMode>
      <RouterProvider router={router} />
      <Mounted />
    </StrictMode>,
  );
});

// The design system last: it re-points the legacy tokens and owns the chrome.
import "./design/tokens.css";
import "./design/base.css";
import "./design/chrome.css";
