/**
 * Overview: renders exactly what admin_metrics() returns. No number on this
 * page is estimated or invented; anything missing shows "—".
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { chapterLabel, formatDate, formatMoney, Loading, Notice } from "../ui";
import { metricEntries, metricNumber, moneyCombine, moneyScale, rangeForDays, ratePercent } from "./adminLogic";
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
    unique_completions?: number;
    paywall_views: number;
  }>;
  active_at_start?: number;
  ended_subscriptions?: number;
  active_by_interval?: Record<string, number>;
  mrr_by_interval?: Record<string, Record<string, number>>;
  failed_payments?: number;
  revenue?: { gross?: Record<string, number>; tax?: Record<string, number>; refunds?: Record<string, number> };
  billing_countries?: Array<{ country: string; payers: number; invoices: number }>;
  invoices_to_review?: Array<{
    stripe_invoice_id: string;
    user_id: string | null;
    billing_country: string | null;
    review_reason: string;
    amount_paid: number;
    currency: string;
    paid_at: string | null;
  }>;
  funnel?: { readers?: number; paywall_viewers?: number; signups?: number; checkout_starters?: number; new_subscribers?: number };
  channels?: Array<{ channel: string; readers: number; signups: number; checkout_starters: number; new_subscribers: number }>;
  reader_countries?: Array<{ country: string; readers: number; checkout_starts: number }>;
}

const FUNNEL_STEPS = [
  ["readers", "Read a chapter"],
  ["paywall_viewers", "Saw the paywall"],
  ["signups", "Signed up"],
  ["checkout_starters", "Started checkout"],
  ["new_subscribers", "Subscribed"],
] as const;

const REVIEW_REASON: Record<string, string> = {
  billing_country_not_offered: "Billing country isn't in “Where Premium is sold”",
};

const pct = (n: unknown, d: unknown): string => ratePercent(n, d) ?? DASH;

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

/** The dashboard's first job, ahead of the numbers: upload manga pages, write blog posts. */
function PublishShortcuts() {
  return (
    <nav className="adm-publish-links" aria-label="Publish">
      <div className="adm-publish-link">
        <h3>Manga chapters</h3>
        <p className="pf-hint">Create a chapter, upload its pages and release it in the reader.</p>
        <p className="pf-actions">
          <Link to="/admin/chapters" className="eu-btn eu-btn--blue eu-btn--sm">
            Chapters
          </Link>
          <Link to="/admin/chapters/new" className="eu-btn eu-btn--plain eu-btn--sm">
            New chapter
          </Link>
        </p>
      </div>
      <div className="adm-publish-link">
        <h3>Blog</h3>
        <p className="pf-hint">Write, preview and publish posts on the Euphorian Archive.</p>
        <p className="pf-actions">
          <Link to="/admin/blog" className="eu-btn eu-btn--blue eu-btn--sm">
            Blog posts
          </Link>
          <Link to="/admin/blog/new" className="eu-btn eu-btn--plain eu-btn--sm">
            New post
          </Link>
        </p>
      </div>
    </nav>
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
  const funnel = data?.funnel ?? {};
  const channels = Array.isArray(data?.channels) ? data.channels : [];
  const readerCountries = Array.isArray(data?.reader_countries) ? data.reader_countries : [];
  const billingCountries = Array.isArray(data?.billing_countries) ? data.billing_countries : [];
  const toReview = Array.isArray(data?.invoices_to_review) ? data.invoices_to_review : [];
  const byInterval = data?.active_by_interval ?? {};
  const mrrByInterval = data?.mrr_by_interval ?? {};
  const revenue = data?.revenue ?? {};
  const rangeText = data?.range ? `${formatDate(data.range.from)} – ${formatDate(data.range.to)}` : "";

  return (
    <section aria-labelledby="adm-overview-h">
      <PublishShortcuts />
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
            <Tile label="Monthly plan" value={byInterval["month"]} note="Now" />
            <Tile label="Annual plan" value={byInterval["year"]} note="Now" />
            <div className="adm-tile">
              <span className="adm-tile__label">Churn</span>
              <span className="adm-tile__value">{pct(data.ended_subscriptions, data.active_at_start)}</span>
              <span className="adm-tile__note">
                In range · {fmt(data.ended_subscriptions)} ended of {fmt(data.active_at_start)} active at the start
              </span>
            </div>
            <Tile label="Failed payments" value={data.failed_payments} note="In range · Stripe retries them" />
          </div>
          {toReview.length > 0 ? (
            <Notice kind="warn">
              {toReview.length === 1 ? "1 paid invoice needs" : `${toReview.length} paid invoices need`} a look (below).
              Nothing was refunded or cancelled automatically.
            </Notice>
          ) : null}

          <h3 className="adm-h3">Revenue</h3>
          <div className="adm-tiles">
            <MoneyTile label="Monthly recurring revenue" value={data.mrr} note="Now, from active subscriptions" />
            <MoneyTile label="From monthly plans" value={mrrByInterval["month"]} note="MRR now" />
            <MoneyTile label="From annual plans" value={mrrByInterval["year"]} note="MRR now · yearly price ÷ 12" />
            <MoneyTile label="Annual run rate" value={moneyScale(data.mrr, 12)} note="MRR × 12" />
            <MoneyTile label="Collected" value={data.collected} note="In range · paid invoices minus refunds" />
            <Tile label="Disputes" value={data.disputes} note="In range" />
          </div>
          <h4 className="adm-h4">Money in range</h4>
          <div className="adm-tiles">
            <MoneyTile label="Gross paid" value={revenue.gross} note="Paid invoices, tax included" />
            <MoneyTile label="Tax" value={revenue.tax} note="Collected and remitted by Stripe" />
            <MoneyTile label="Refunds" value={revenue.refunds} />
            <MoneyTile
              label="Net before Stripe fees"
              value={moneyCombine([revenue.gross], [revenue.tax, revenue.refunds])}
              note="Gross − tax − refunds"
            />
          </div>
          <p className="pf-hint">
            Stripe's fees aren't here: the server's key deliberately can't read the Stripe balance. See Stripe → Reports
            for fees and payouts. A refund includes its tax, so net is slightly understated when taxed invoices are
            refunded.
          </p>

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

          <h3 className="adm-h3">Funnel</h3>
          <p className="pf-hint">
            Distinct readers in range (a visitor who later signs in counts once). Conversion is against everyone who
            read a chapter.
          </p>
          <TableWrap label="Reader funnel">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col" className="num">
                    Readers
                  </th>
                  <th scope="col" className="num">
                    Of readers
                  </th>
                  <th scope="col" className="num">
                    From previous step
                  </th>
                </tr>
              </thead>
              <tbody>
                {FUNNEL_STEPS.map(([key, label], i) => (
                  <tr key={key}>
                    <td>{label}</td>
                    <td className="num">{fmt(funnel[key])}</td>
                    <td className="num">{i === 0 ? DASH : pct(funnel[key], funnel.readers)}</td>
                    <td className="num">{i === 0 ? DASH : pct(funnel[key], funnel[FUNNEL_STEPS[i - 1]![0]])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          <h3 className="adm-h3">Channels</h3>
          <p className="pf-hint">
            Each reader is credited to where they first arrived from (UTM source, else referring site): Substack,
            WEBTOON, Search, Social, Other or Direct.
          </p>
          {channels.length === 0 ? (
            <p className="pf-muted">No readers recorded in this range.</p>
          ) : (
            <TableWrap label="Channels">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">Channel</th>
                    <th scope="col" className="num">
                      Readers
                    </th>
                    <th scope="col" className="num">
                      Sign-ups
                    </th>
                    <th scope="col" className="num">
                      Checkouts started
                    </th>
                    <th scope="col" className="num">
                      Subscribed
                    </th>
                    <th scope="col" className="num">
                      Reader → subscriber
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {channels.map((c) => (
                    <tr key={c.channel}>
                      <td>{c.channel}</td>
                      <td className="num">{fmt(c.readers)}</td>
                      <td className="num">{fmt(c.signups)}</td>
                      <td className="num">{fmt(c.checkout_starters)}</td>
                      <td className="num">{fmt(c.new_subscribers)}</td>
                      <td className="num">{pct(c.new_subscribers, c.readers)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}

          <div className="adm-grid-2">
            <div>
              <h3 className="adm-h3">Readers by country</h3>
              <p className="pf-hint">From the visitor's connection; “??” is unknown. Top 50.</p>
              {readerCountries.length === 0 ? (
                <p className="pf-muted">No readers recorded in this range.</p>
              ) : (
                <TableWrap label="Readers by country">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th scope="col">Country</th>
                        <th scope="col" className="num">
                          Readers
                        </th>
                        <th scope="col" className="num">
                          Checkout starts
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {readerCountries.map((r) => (
                        <tr key={r.country}>
                          <td>{r.country}</td>
                          <td className="num">{fmt(r.readers)}</td>
                          <td className="num">{fmt(r.checkout_starts)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </div>
            <div>
              <h3 className="adm-h3">Payers by billing country</h3>
              <p className="pf-hint">From the billing address on paid invoices in range. Top 50.</p>
              {billingCountries.length === 0 ? (
                <p className="pf-muted">No paid invoices in this range.</p>
              ) : (
                <TableWrap label="Payers by billing country">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th scope="col">Country</th>
                        <th scope="col" className="num">
                          Payers
                        </th>
                        <th scope="col" className="num">
                          Invoices
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {billingCountries.map((b) => (
                        <tr key={b.country}>
                          <td>{b.country}</td>
                          <td className="num">{fmt(b.payers)}</td>
                          <td className="num">{fmt(b.invoices)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </div>
          </div>

          {toReview.length > 0 ? (
            <>
              <h3 className="adm-h3">Invoices to review</h3>
              <p className="pf-hint">
                Paid from a billing country you don't sell to. Decide in Stripe whether to refund or keep; the reader's
                access continues meanwhile.
              </p>
              <TableWrap label="Invoices to review">
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th scope="col">Invoice</th>
                      <th scope="col">Country</th>
                      <th scope="col">Why</th>
                      <th scope="col" className="num">
                        Paid
                      </th>
                      <th scope="col">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {toReview.map((r) => (
                      <tr key={r.stripe_invoice_id}>
                        <td>
                          <code>{r.stripe_invoice_id}</code>
                        </td>
                        <td>{r.billing_country ?? DASH}</td>
                        <td>{REVIEW_REASON[r.review_reason] ?? r.review_reason}</td>
                        <td className="num">{formatMoney(r.amount_paid, r.currency)}</td>
                        <td className="nowrap">{r.paid_at ? formatDate(r.paid_at) : DASH}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          ) : null}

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
                      Completion rate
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
                      <td className="num">{pct(c.unique_completions, c.unique_readers)}</td>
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
