/**
 * The way in and the way around: the homepage is the fountain and nothing
 * else, interior pages carry the compact nav and footer, and the nav follows
 * the orbs (order, colours, destinations). Rendered with react-dom/server
 * inside a MemoryRouter (no DOM needed).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, RouterProvider, Routes, createMemoryRouter } from "react-router-dom";
import { Home } from "../src/pages/Home";
import { Nav } from "../src/layout/Nav";
import { Footer } from "../src/layout/Footer";
import { Layout } from "../src/layout/Layout";
import { VERTICALS, verticalFor } from "../src/layout/siteLinks";
import { FOUNTAIN_ORBS } from "../src/fountain/fountain";

const render = (node: React.ReactElement, path = "/"): string =>
  renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>);

describe("Home — the Black Water Fountain, full screen", () => {
  const html = render(<Home />);

  it("is the fountain stage and nothing else: one heading, no landing sections", () => {
    expect(html).toContain('class="bwf-stage"');
    expect(html).toContain('<h1 class="bwf-title');
    expect((html.match(/<h1[ >]/g) ?? []).length).toBe(1);
    expect((html.match(/<section[ >]/g) ?? []).length).toBe(0);
    for (const gone of ["hub-panel", "Join the Euphoria Dispatch", "hub-hero", "eu-signup", "maps/"]) {
      expect(html).not.toContain(gone);
    }
  });

  it("keeps the four orb links, named for screen readers, behind a skip target", () => {
    expect(html).toContain('id="fountain-orbs"');
    for (const orb of FOUNTAIN_ORBS) expect(html).toContain(`href="${orb.to}"`);
    expect(html).toContain("Four lights over the Black Water Fountain lead into it");
  });

  it("puts the menu in the fountain's own corner chrome, not a bar", () => {
    expect(html).toContain("bwf-chrome-slot");
    expect(html).toContain('aria-controls="bw-sheet"');
    expect(html).not.toContain('class="bw-nav"');
  });
});

describe("Layout — fountain versus interior", () => {
  // Layout uses ScrollRestoration, which needs a data router.
  const page = (path: string): string =>
    renderToStaticMarkup(
      <RouterProvider
        router={createMemoryRouter(
          [
            {
              element: <Layout />,
              children: [
                { path: "/", element: <p>fountain</p> },
                { path: "*", element: <p>interior</p> },
              ],
            },
          ],
          { initialEntries: [path] },
        )}
      />,
    );

  it("gives the fountain the whole screen: no nav, no footer", () => {
    const html = page("/");
    expect(html).toContain("eu-shell--fountain");
    expect(html).not.toContain('class="bw-nav"');
    expect(html).not.toContain("bw-footer");
    expect(html).toContain('href="#fountain-orbs"');
  });

  it("gives interior pages the nav, the footer and their vertical's accent", () => {
    const manga = page("/manga/chapters");
    expect(manga).toContain('class="bw-nav"');
    expect(manga).toContain("bw-footer");
    expect(manga).toContain('data-vertical="manga"');
    expect(page("/play")).toContain('data-vertical="tcg"');
    expect(page("/atlas")).not.toContain("data-vertical");
  });
});

describe("Nav — the orbs, as a compact bar", () => {
  const html = render(<Nav />, "/shop");

  it("lists the four verticals in the fountain's order, with the orbs' colours", () => {
    expect(VERTICALS.map((v) => [v.to, v.label, v.color])).toEqual(FOUNTAIN_ORBS.map((o) => [o.to, o.label, o.color]));
    const order = VERTICALS.map((v) => html.indexOf(`href="${v.to}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect((html.match(/bw-nav__link--vertical/g) ?? []).length).toBe(4);
  });

  it("marks the current vertical and leads back to the fountain", () => {
    expect(html).toMatch(/href="\/shop"[^>]*data-current="true"|data-current="true"[^>]*href="\/shop"/);
    expect((html.match(/data-current="true"/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-label="EUPHORIA: return to the fountain"');
    expect(html).toContain('href="/"');
  });

  it("keeps the quieter links and a closed menu", () => {
    expect(html).toContain('href="/cards"');
    expect(html).toContain('href="/atlas"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("bw-sheet-backdrop");
  });

  it("maps every route to its vertical", () => {
    expect(verticalFor("/manga")).toBe("manga");
    expect(verticalFor("/manga/read/x")).toBe("manga");
    expect(verticalFor("/premium")).toBe("manga");
    expect(verticalFor("/shop")).toBe("shop");
    expect(verticalFor("/blog/dwarves")).toBe("blog");
    expect(verticalFor("/play")).toBe("tcg");
    expect(verticalFor("/cards")).toBe("tcg");
    expect(verticalFor("/atlas")).toBeNull();
    expect(verticalFor("/account")).toBeNull();
  });
});

describe("Footer", () => {
  it("links every vertical and the world", () => {
    const html = render(<Footer />, "/blog");
    for (const v of VERTICALS) expect(html).toContain(`href="${v.to}"`);
    expect(html).toContain('href="/cards"');
    expect(html).toContain('href="/atlas"');
  });
});

describe("BlogPost — faction banner", () => {
  it("shows the faction emblem on faction files but never on the Shamans page", async () => {
    const { BlogPost } = await import("../src/pages/BlogPost");
    const page = (path: string): string =>
      renderToStaticMarkup(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/blog/:slug" element={<BlogPost />} />
          </Routes>
        </MemoryRouter>,
      );
    expect(page("/blog/dwarves")).toContain("images/factions/dwarf_faction.webp");
    expect(page("/blog/monks")).toContain("images/factions/monk_faction.webp");
    expect(page("/blog/surfers")).toContain("images/factions/surfer_faction.webp");
    const shamans = page("/blog/shamans");
    expect(shamans).not.toContain("images/factions/");
    expect(shamans).toContain("RESTRICTED");
  });
});

describe("Play — the TCG landing", () => {
  it("launches the beta with a real navigation and shows real card art", async () => {
    const { Play } = await import("../src/pages/Play");
    const html = render(<Play />, "/play");
    expect(html).toContain('href="/beta/"');
    expect(html).toContain("Launch the Beta");
    expect((html.match(/class="tcg-card /g) ?? []).length).toBe(3);
    expect(html).toContain("optimized/");
  });
});
