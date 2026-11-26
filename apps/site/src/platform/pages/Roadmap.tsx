/**
 * /roadmap — the public production roadmap. Off until the admin sets
 * roadmap_enabled. Money appears ONLY as the amounts an administrator entered
 * on an item (never computed from revenue); bodies are plain text.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { publicMediaUrl } from "../api";
import { usePublicSettings } from "../settings";
import type { RoadmapItem } from "../types";
import { Badge, Loading, Notice, formatDate, formatMoney } from "../ui";
import { loadRoadmap } from "./hubDb";
import { ROADMAP_STATUS, groupRoadmap, missionText, progressPercent } from "./hubLogic";
import "./pages.css";

export function Roadmap() {
  usePageTitle("Roadmap");
  const { settings, loaded } = usePublicSettings();
  const enabled = settings.roadmap_enabled === true;
  const [items, setItems] = useState<RoadmapItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!loaded || !enabled) return;
    let alive = true;
    void loadRoadmap().then((rows) => {
      if (!alive) return;
      if (rows === null) setFailed(true);
      else setItems(rows);
    });
    return () => {
      alive = false;
    };
  }, [loaded, enabled]);

  if (!loaded) {
    return (
      <div className="pf-page pf-roadmap">
        <Loading />
      </div>
    );
  }

  if (!enabled) {
    return (
      <div className="pf-page pf-roadmap">
        <div className="pf-medium">
          <p className="pf-eyebrow">Production roadmap</p>
          <h1 className="pf-title">Roadmap coming soon</h1>
          <p className="pf-lede">
            We're preparing a public view of what's being made for EUPHORIA: the manga, the artists joining the team,
            commissioned art, and production updates.
          </p>
          <p className="pf-mission pf-roadmap__mission">{missionText(settings)}</p>
          <div className="pf-actions pf-roadmap__links">
            <Link to="/manga" className="eu-btn eu-btn--purple">
              Explore the manga
            </Link>
            <Link to="/blog" className="eu-btn eu-btn--plain">
              Follow development
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const groups = items ? groupRoadmap(items) : [];

  return (
    <div className="pf-page pf-roadmap">
      <div className="pf-medium">
        <p className="pf-eyebrow">Production roadmap</p>
        <h1 className="pf-title">What we're building</h1>
        <p className="pf-lede">Where EUPHORIA is headed, and what's already done. Updated by the team as work moves.</p>
        <p className="pf-mission pf-roadmap__mission">{missionText(settings)}</p>
      </div>

      {failed ? (
        <div className="pf-section">
          <Notice kind="warn">The roadmap couldn't be loaded right now. Please try again shortly.</Notice>
        </div>
      ) : items === null ? (
        <Loading />
      ) : groups.length === 0 ? (
        <p className="pf-section pf-muted">Nothing on the roadmap yet. Check back soon.</p>
      ) : (
        groups.map((g) => (
          <section key={g.category} className="pf-section" aria-labelledby={`roadmap-${g.category}`}>
            <h2 id={`roadmap-${g.category}`}>{g.label}</h2>
            <ul className="pf-roadmap__list">
              {g.items.map((item) => (
                <li key={item.id}>
                  <RoadmapCard item={item} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function RoadmapCard({ item }: { item: RoadmapItem }) {
  const [imgFailed, setImgFailed] = useState(false);
  const status = ROADMAP_STATUS[item.status] ?? ROADMAP_STATUS.planned;
  const img = publicMediaUrl(item.image_asset_id);
  const raw = item.goal_amount_cents;
  const goal = raw !== null && Number.isFinite(raw) && raw > 0 ? raw : null;
  const pct = goal !== null ? progressPercent(item.current_amount_cents, goal) : null;
  const titleId = `roadmap-item-${item.id}`;
  return (
    <article className="pf-panel pf-roadmap__item" aria-labelledby={titleId}>
      {img && !imgFailed ? (
        <img
          className="pf-roadmap__img"
          src={img}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : null}
      <div className="pf-roadmap__text">
        <div className="pf-roadmap__head">
          <h3 id={titleId}>{item.title}</h3>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        {item.published_at ? (
          <p className="pf-hint">
            <time dateTime={item.published_at}>{formatDate(item.published_at)}</time>
          </p>
        ) : null}
        {item.body ? <p className="pf-roadmap__body">{item.body}</p> : null}
        {goal !== null ? (
          <div className="pf-roadmap__goal">
            {pct !== null ? (
              <div
                className="pf-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-label={`${item.title}: ${pct}% of goal`}
              >
                <span className="pf-progress__fill" style={{ width: `${pct}%` }} />
              </div>
            ) : null}
            <p className="pf-roadmap__amounts">
              {item.current_amount_cents !== null
                ? `${formatMoney(item.current_amount_cents, "usd")} of ${formatMoney(goal, "usd")}`
                : `Goal: ${formatMoney(goal, "usd")}`}
            </p>
            {item.amount_note ? <p className="pf-hint pf-roadmap__note">{item.amount_note}</p> : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
