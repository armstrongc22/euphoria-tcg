/**
 * Every page's stylesheet, in the main bundle, in the order the pages used to
 * load them when they were all part of it (routes.tsx order, depth first).
 * The pages load on demand now (routes.tsx), but their CSS stays here: one
 * small sheet, so a prerendered page is styled before its script arrives and
 * the cascade never depends on which page was opened first. The pages still
 * import their own CSS too; Vite keeps each file once, here.
 */
import "./pages/play.css";
import "./cards/card.css";
import "./pages/cards.css";
import "./pages/manga.css";
import "./pages/blog.css";
import "./atlas/atlas.css";
