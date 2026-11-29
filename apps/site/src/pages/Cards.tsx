import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { cards } from "@euphoria/core/cards";
import { filterCards, uniqueFactions, uniqueTypes } from "@euphoria/core/filters";
import { sortCards } from "@euphoria/core/sort";
import type { Card } from "../cards/types";
import { CardTile } from "../cards/CardTile";
import { CardDetailModal } from "../cards/CardDetailModal";
import { usePageTitle } from "../usePageTitle";
import "./cards.css";

// Control options are derived from the live data via the shared core helpers, so
// they always match what's actually in the archive.
const FACTIONS = uniqueFactions(cards);
const TYPES = uniqueTypes(cards);

type SortKey = "grouped" | "name" | "type" | "faction";

/** Apply the chosen sort. "grouped" reuses core's deterministic sortCards. */
function applySort(list: readonly Card[], key: SortKey): Card[] {
  switch (key) {
    case "name":
      return [...list].sort((a, b) => a.name.localeCompare(b.name));
    case "type":
      return [...list].sort(
        (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
      );
    case "faction":
      return [...list].sort(
        (a, b) =>
          a.faction.localeCompare(b.faction) || a.name.localeCompare(b.name),
      );
    case "grouped":
    default:
      return sortCards(list);
  }
}

/** Runs of consecutive cards from one faction (the faction-first sorts). */
function groupByFaction(list: readonly Card[]): { faction: string; cards: Card[] }[] {
  const groups: { faction: string; cards: Card[] }[] = [];
  for (const card of list) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.faction === card.faction) last.cards.push(card);
    else groups.push({ faction: card.faction, cards: [card] });
  }
  return groups;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * The card archive. Reads the real card list and the pure filter/sort logic
 * from @euphoria/core — the same source of truth the beta and engine use — with
 * no engine or schema changes. Faction/type filtering reuses core's
 * `filterCards`; name search is applied on top so it stays name-only.
 */
export function Cards() {
  usePageTitle("Cards");
  // Deep links like /cards?faction=Dwarf (used by the blog faction pages)
  // pre-filter the archive; unknown values fall back to "all". The URL is the
  // source of truth for the faction facet, so in-app navigations to a
  // different ?faction (or to plain /cards) update the already-mounted page,
  // and choosing a faction rewrites the URL — filtered views stay shareable.
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const wanted = searchParams.get("faction");
  const faction = wanted !== null && FACTIONS.includes(wanted) ? wanted : "all";
  const setFaction = (value: string): void => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === "all") next.delete("faction");
        else next.set("faction", value);
        return next;
      },
      { replace: true },
    );
  };
  const [type, setType] = useState("all");
  const [sort, setSort] = useState<SortKey>("grouped");
  const [selected, setSelected] = useState<Card | null>(null);
  const railRef = useRef<HTMLDivElement>(null);

  // On phones the faction row swipes sideways: keep the chosen one in view
  // (a deep link such as ?faction=Surfer may land on one past the edge).
  useEffect(() => {
    const row = railRef.current;
    const on = row?.querySelector<HTMLElement>('[data-checked="true"]');
    if (row == null || on == null || row.scrollWidth <= row.clientWidth) return;
    if (typeof row.scrollTo !== "function") return;
    row.scrollTo({ left: Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2) });
  }, [faction]);

  const visible = useMemo(() => {
    // Faction + type via the shared core filter; cost left open here.
    const byFacets = filterCards(cards, {
      faction,
      type,
      cost: "all",
      search: "",
    });
    const query = search.trim().toLowerCase();
    const byName =
      query === ""
        ? byFacets
        : byFacets.filter((card) => card.name.toLowerCase().includes(query));
    return applySort(byName, sort);
  }, [search, faction, type, sort]);

  // How many cards each faction holds under the other filters (type + name),
  // so every faction choice shows what it would reveal.
  const factionCounts = useMemo(() => {
    const byType = filterCards(cards, { faction: "all", type, cost: "all", search: "" });
    const query = search.trim().toLowerCase();
    const counts = new Map<string, number>();
    let total = 0;
    for (const card of byType) {
      if (query !== "" && !card.name.toLowerCase().includes(query)) continue;
      counts.set(card.faction, (counts.get(card.faction) ?? 0) + 1);
      total += 1;
    }
    return { counts, total };
  }, [search, type]);

  const groups = sort === "grouped" || sort === "faction" ? groupByFaction(visible) : null;

  const hasActiveFilters =
    search.trim() !== "" || faction !== "all" || type !== "all";

  function clearFilters(): void {
    setSearch("");
    setFaction("all");
    setType("all");
  }

  const options = [
    { value: "all", label: "All", count: factionCounts.total },
    ...FACTIONS.map((name) => ({ value: name, label: name, count: factionCounts.counts.get(name) ?? 0 })),
  ];

  return (
    <div className="ca">
      <header className="ca-head">
        <p className="bw-eyebrow">Free trading card game</p>
        <h1 className="bw-display">The Card Archive</h1>
        <p className="bw-lede">
          Every card in the EUPHORIA TCG, with its full art. Browse by faction, search by name, and choose a card to
          see it whole.
        </p>
        <Link to="/play" className="bw-more">
          Play the beta
        </Link>
      </header>

      <div className="ca-tools">
        <fieldset className="ca-factions">
          <legend className="bw-sr">Faction</legend>
          {/* One row: wraps on wide screens, swipes sideways on phones. */}
          <div className="ca-factions__row" ref={railRef}>
            {options.map((option) => (
              <label
                key={option.value}
                className="ca-faction"
                data-checked={faction === option.value}
                data-empty={option.count === 0}
              >
                <input
                  type="radio"
                  name="ca-faction"
                  className="bw-sr"
                  value={option.value}
                  checked={faction === option.value}
                  onChange={() => setFaction(option.value)}
                />
                <span className="ca-faction__name">{option.label}</span>
                <span className="ca-faction__n">{option.count}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="ca-controls">
          <label className="ca-search">
            <svg className="ca-search__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M15 15l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              className="eu-input ca-search__input"
              type="search"
              placeholder="Search by name…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search cards by name"
            />
          </label>
          <select
            className="eu-input ca-select"
            value={type}
            onChange={(event) => setType(event.target.value)}
            aria-label="Filter by card type"
          >
            <option value="all">All types</option>
            {TYPES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <select
            className="eu-input ca-select"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            aria-label="Sort cards"
          >
            <option value="grouped">Sort: Grouped</option>
            <option value="name">Sort: Name</option>
            <option value="type">Sort: Type</option>
            <option value="faction">Sort: Faction</option>
          </select>
          {hasActiveFilters && (
            <button type="button" className="eu-btn eu-btn--ghost ca-clear" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>

        <p className="bw-meta ca-count" role="status">
          Showing <strong>{visible.length}</strong> of {cards.length} cards
        </p>
      </div>

      {visible.length === 0 ? (
        <div className="ca-empty">
          <p>No cards match those filters.</p>
          <button type="button" className="eu-btn eu-btn--ghost" onClick={clearFilters}>
            Clear filters
          </button>
        </div>
      ) : groups !== null ? (
        groups.map((group) => {
          const headingId = `ca-group-${group.faction.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
          return (
            <section key={group.faction} className="ca-group" aria-labelledby={headingId}>
              <header className="ca-group__head">
                <h2 className="bw-heading" id={headingId}>
                  {group.faction}
                </h2>
                <span className="bw-meta">{plural(group.cards.length, "card")}</span>
              </header>
              <ul className="ca-grid">
                {group.cards.map((card) => (
                  <li key={card.id}>
                    <CardTile card={card} onSelect={setSelected} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      ) : (
        <ul className="ca-grid ca-grid--flat">
          {visible.map((card) => (
            <li key={card.id}>
              <CardTile card={card} onSelect={setSelected} />
            </li>
          ))}
        </ul>
      )}

      {selected !== null && (
        <CardDetailModal card={selected} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}
