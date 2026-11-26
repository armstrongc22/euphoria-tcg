/**
 * Overview: renders exactly what admin_metrics() returns. No number on this
 * page is estimated or invented; anything missing shows "—".
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { chapterLabel, formatDate, formatMoney, Loading, Notice } from "../ui";
import { metricEntries, metricNumber, rangeForDays } from "./adminLogic";
import { errorText, rpc } from "./adminDb";
import { DASH, TableWrap, useBillingMode } from "./kit";

/** Shape of public.admin_metrics(p_livemode, p_from, p_to). Every key may be absent. */
export interface AdminMetrics {
  range?: { from: string; to: string; livemode: boolean };
  registered_users?: number;
  reader_accounts?: number;
  verified_readers?: number;
  active_subscribers?: number;
  past_due_subscribers?: number;
  pending_cancellations?: number;
  complimentary_active?: number;
  new_subscriptions?: number;
  cancelled_subscriptions?: number;
  mrr?: Record<string, number>;
  collected?: Record<string, number>;
  disputes?: number;
  events?: Record<string, number>;
  unique_readers?: number;
  cta_clicks?: Record<string, number>;
  acquisition?: Array<{ source: string; chapter_opens: number; checkouts: number }>;
  chapters?: Array<{
    id: string;
    slug: string;
    number: number | string;
    title: string;
    opens: number;
    unique_readers: number;
    completions: number;
    paywall_views: number;
  }>;
}

const PRESETS = [7, 30, 90] as const;

const EVENT_LABEL: Record<string, string> = {
  chapter_open: "Chapter opens",
  chapter_complete: "Chapter completions",
  paywall_view: "Paywall views",
  cta_click: "CTA clicks",
  checkout_start: "Checkout starts",
  signup: "Sign-ups",
  subscribe_success: "Subscriptions completed",
};

const CTA_LABEL: Record<string, string> = {
  amazon: "Amazon",
  subscribe: "Subscribe",
  kickstarter: "Kickstarter",
  founder_list: "Founder List",
  shop: "Shop",
};

const nf = new Intl.NumberFormat();

function fmt(v: unknown): string {
  const n = metricNumber(v);
  return n === null ? DASH : nf.format(n);
}

function Tile({ label, value, note }: { label: string; value: unknown; note?: string }) {
  return (
    <div className="adm-tile">
      <span className="adm-tile__label">{label}</span>
      <span className="adm-tile__value">{fmt(value)}</span>
      {note ? <span className="adm-tile__note">{note}</span> : null}
    </div>
  );
}

function MoneyTile({ label, value, note }: { label: string; value: unknown; note?: string }) {
  const entries = metricEntries(value);
  return (
    <div className="adm-tile">
      <span className="adm-tile__label">{label}</span>
      {entries.length === 0 ? (
        <span className="adm-tile__value">{DASH}</span>
      ) : (
        entries.map(([cur, amount]) => (
          <span key={cur} className="adm-tile__value">
            {formatMoney(amount, cur)}
          </span>
        ))
      )}
      {note ? <span className="adm-tile__note">{note}</span> : null}
    </div>
  );
}

export function AdminOverview() {
  const { livemode, known, ready } = useBillingMode();
  const [days, setDays] = useState<(typeof PRESETS)[number]>(30);
  const [data, setData] = useState<AdminMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const { from, to } = rangeForDays(days);
    try {
      const res = await rpc<AdminMetrics | null>("admin_metrics", { p_livemode: livemode, p_from: from, p_to: to });
      setData(res ?? {});
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [days, livemode]);

  useEffect(() => {
    // Wait for /api/me so the first query uses the right billing mode.
    if (ready) void load();
  }, [load, ready]);

  const events = data?.events ?? {};
  const eventRows = metricEntries(data?.events);
  const ctaRows = metricEntries(data?.cta_clicks);
  const acquisition = Array.isArray(data?.acquisition) ? data.acquisition : [];
  const chapters = Array.isArray(data?.chapters) ? data.chapters : [];
  const rangeText = data?.range ? `${formatDate(data.range.from)} – ${formatDate(data.range.to)}` : "";

  return (
    <section aria-labelledby="adm-overview-h">
      <div className="adm-toolbar">
        <h2 id="adm-overview-h" className="adm-h2">
          Overview
        </h2>
        <div className="adm-seg" role="group" aria-label="Date range">
          {PRESETS.map((d) => (
            <button
              key={d}
              type="button"
              className={`adm-seg__btn${d === days ? " is-active" : ""}`}
              aria-pressed={d === days}
              onClick={() => setDays(d)}
            >
              {d} days
            </button>
          ))}
        </div>
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
      </div>
      <p className="pf-hint">
        {rangeText ? `Range: ${rangeText}. ` : ""}
        Billing figures are for {livemode ? "live" : "test"} mode.
        {known ? "" : " (Couldn't reach the account service to confirm the mode; showing test mode.)"}
      </p>

      {error ? <Notice kind="error">Couldn't load metrics: {error}</Notice> : null}
      {loading && !data ? <Loading label="Loading metrics…" /> : null}

      {data ? (
        <div aria-busy={loading}>
          <h3 className="adm-h3">Audience</h3>
          <div className="adm-tiles">
            <Tile label="Registered users" value={data.registered_users} note="All time" />
            <Tile label="Reader accounts" value={data.reader_accounts} note="All time" />
            <Tile label="Verified readers" value={data.verified_readers} note="All time" />
          </div>

          <h3 className="adm-h3">Subscribers</h3>
          <div className="adm-tiles">
            <Tile label="Active subscribers" value={data.active_subscribers} note="Now · incl. past due" />
            <Tile label="Past due" value={data.past_due_subscribers} note="Now" />
            <Tile label="Pending cancellation" value={data.pending_cancellations} note="Now" />
            <Tile label="Complimentary access" value={data.complimentary_active} note="Now" />
            <Tile label="New subscriptions" value={data.new_subscriptions} note="In range" />
            <Tile label="Cancelled subscriptions" value={data.cancelled_subscriptions} note="In range" />
          </div>

          <h3 className="adm-h3">Revenue</h3>
          <div className="adm-tiles">
            <MoneyTile label="Monthly recurring revenue" value={data.mrr} note="Now, from active subscriptions" />
            <MoneyTile label="Collected" value={data.collected} note="In range · paid invoices minus refunds" />
            <Tile label="Disputes" value={data.disputes} note="In range" />
          </div>
          <p className="pf-hint">Gross amounts from Stripe; before fees and taxes.</p>

          <h3 className="adm-h3">Reader activity</h3>
          <div className="adm-tiles">
            <Tile label="Chapter opens" value={events["chapter_open"]} note="In range" />
            <Tile label="Completions" value={events["chapter_complete"]} note="In range" />
            <Tile label="Paywall views" value={events["paywall_view"]} note="In range" />
            <Tile label="Unique readers" value={data.unique_readers} note="In range" />
          </div>

          <div className="adm-grid-2">
            <div>
              <h3 className="adm-h3">All events</h3>
              {eventRows.length === 0 ? (
                <p className="pf-muted">No events in this range.</p>
              ) : (
                <TableWrap label="Events in range">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th scope="col">Event</th>
                        <th scope="col" className="num">
                          Count
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {eventRows.map(([k, n]) => (
                        <tr key={k}>
                          <td>{EVENT_LABEL[k] ?? k}</td>
                          <td className="num">{nf.format(n)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </div>
            <div>
              <h3 className="adm-h3">CTA clicks by type</h3>
              {ctaRows.length === 0 ? (
                <p className="pf-muted">No CTA clicks in this range.</p>
              ) : (
                <TableWrap label="CTA clicks">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th scope="col">CTA</th>
                        <th scope="col" className="num">
                          Clicks
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {ctaRows.map(([k, n]) => (
                        <tr key={k}>
                          <td>{CTA_LABEL[k] ?? k}</td>
                          <td className="num">{nf.format(n)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </div>
          </div>

          <h3 className="adm-h3">Acquisition sources</h3>
          <p className="pf-hint">UTM source, else referring site, else “direct”. Top 25 by chapter opens.</p>
          {acquisition.length === 0 ? (
            <p className="pf-muted">No visits recorded in this range.</p>
          ) : (
            <TableWrap label="Acquisition sources">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col" className="num">
                      Chapter opens
                    </th>
                    <th scope="col" className="num">
                      Checkout starts
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {acquisition.map((a, i) => (
                    <tr key={`${a.source}-${i}`}>
                      <td>{a.source || DASH}</td>
                      <td className="num">{fmt(a.chapter_opens)}</td>
                      <td className="num">{fmt(a.checkouts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}

          <h3 className="adm-h3">Chapters</h3>
          <p className="pf-hint">Non-draft chapters, newest first (up to 100). Counts are for the selected range.</p>
          {chapters.length === 0 ? (
            <p className="pf-muted">No published, scheduled or archived chapters yet.</p>
          ) : (
            <TableWrap label="Per-chapter reader stats">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">Chapter</th>
                    <th scope="col">Title</th>
                    <th scope="col" className="num">
                      Opens
                    </th>
                    <th scope="col" className="num">
                      Unique readers
                    </th>
                    <th scope="col" className="num">
                      Completions
                    </th>
                    <th scope="col" className="num">
                      Paywall views
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {chapters.map((c) => (
                    <tr key={c.id}>
                      <td className="nowrap">{chapterLabel(c.number)}</td>
                      <td>
                        <Link to={`/admin/chapters/${c.id}`}>{c.title}</Link>
                      </td>
                      <td className="num">{fmt(c.opens)}</td>
                      <td className="num">{fmt(c.unique_readers)}</td>
                      <td className="num">{fmt(c.completions)}</td>
                      <td className="num">{fmt(c.paywall_views)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </div>
      ) : null}
    </section>
  );
}
