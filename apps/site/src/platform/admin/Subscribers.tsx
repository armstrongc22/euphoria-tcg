/**
 * Find readers (admin_find_users) and manage complimentary access grants.
 * Paid subscriptions are managed in Stripe, never here.
 */
import { Fragment, useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { formatDate, formatDateTime, Loading, Notice } from "../ui";
import { grantActive, localTimeZone, validateGrant } from "./adminLogic";
import { db, errorText, rpc, run } from "./adminDb";
import { DASH, LiveStatus, TableWrap, useBillingMode, type StatusValue } from "./kit";

/** Row of public.admin_find_users(p_query, p_livemode). */
interface FoundUser {
  user_id: string;
  email: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  email_verified: boolean;
  subscription_status: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  has_active_grant: boolean;
}

interface GrantRow {
  id: string;
  user_id: string;
  reason: string;
  starts_at: string;
  ends_at: string | null;
  granted_by: string | null;
  revoked_at: string | null;
  created_at: string;
}

const SUB_LABEL: Record<string, string> = {
  active: "Active",
  trialing: "Trialing",
  past_due: "Past due",
  canceled: "Cancelled",
  unpaid: "Unpaid",
  incomplete: "Incomplete",
  incomplete_expired: "Incomplete (expired)",
  paused: "Paused",
};

export function AdminSubscribers() {
  const { livemode, known, ready } = useBillingMode();
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<FoundUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState("");

  const search = useCallback(
    async (q: string) => {
      setLoading(true);
      setError(null);
      try {
        const data = await rpc<FoundUser[] | null>("admin_find_users", { p_query: q.trim(), p_livemode: livemode });
        setRows(data ?? []);
        setLastQuery(q.trim());
      } catch (e) {
        setError(errorText(e));
      } finally {
        setLoading(false);
      }
    },
    [livemode],
  );

  useEffect(() => {
    if (ready) void search("");
    // Initial list only; later searches are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, livemode]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void search(query);
  };

  const stripeUrl = livemode ? "https://dashboard.stripe.com/subscriptions" : "https://dashboard.stripe.com/test/subscriptions";

  return (
    <section aria-labelledby="adm-subs-h">
      <h2 id="adm-subs-h" className="adm-h2">
        Subscribers
      </h2>
      <Notice kind="info">
        Paid subscriptions (cancellations, refunds, payment issues) are managed in Stripe, not here.{" "}
        <a href={stripeUrl} target="_blank" rel="noopener noreferrer" className="adm-strong-link">
          Open Stripe {livemode ? "" : "(test mode) "}↗
        </a>
        <br />
        Here you can look readers up and give or revoke complimentary access.
        {known ? "" : " (Billing mode couldn't be confirmed; showing test-mode subscription data.)"}
      </Notice>

      <form className="adm-search" role="search" onSubmit={onSubmit}>
        <label htmlFor={searchId} className="pf-label">
          Email or user ID
        </label>
        <div className="adm-input-row">
          <input
            id={searchId}
            className="pf-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="name@example.com"
            autoComplete="off"
          />
          <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={loading}>
            Search
          </button>
        </div>
        <span className="pf-hint">Partial emails match. Empty shows the 50 newest accounts.</span>
      </form>

      {error ? <Notice kind="error">Search failed: {error}</Notice> : null}
      {loading && !rows ? <Loading label="Searching…" /> : null}
      <p className="adm-status" role="status" aria-live="polite">
        {rows && !loading ? `${rows.length} account${rows.length === 1 ? "" : "s"}${lastQuery ? ` matching “${lastQuery}”` : ""}${rows.length === 50 ? " (first 50)" : ""}.` : ""}
      </p>

      {rows && rows.length > 0 ? (
        <TableWrap label="Accounts">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Joined</th>
                <th scope="col">Last sign-in</th>
                <th scope="col">Verified</th>
                <th scope="col">Subscription ({livemode ? "live" : "test"})</th>
                <th scope="col">Complimentary</th>
                <th scope="col">
                  <span className="adm-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <Fragment key={u.user_id}>
                  <tr>
                    <td className="adm-break">
                      {u.email ?? DASH}
                      <span className="adm-sub adm-mono">{u.user_id}</span>
                    </td>
                    <td className="nowrap">{formatDate(u.created_at) || DASH}</td>
                    <td className="nowrap">{formatDate(u.last_sign_in_at) || DASH}</td>
                    <td>{u.email_verified ? "Yes" : "No"}</td>
                    <td>
                      {u.subscription_status ? SUB_LABEL[u.subscription_status] ?? u.subscription_status : DASH}
                      {u.subscription_status && u.current_period_end ? (
                        <span className="adm-sub">
                          {u.cancel_at_period_end ? "Ends" : "Period ends"} {formatDate(u.current_period_end)}
                        </span>
                      ) : null}
                    </td>
                    <td>{u.has_active_grant ? "Yes" : "No"}</td>
                    <td className="nowrap">
                      <button
                        type="button"
                        className="pf-link-btn"
                        aria-expanded={open === u.user_id}
                        aria-controls={`grants-${u.user_id}`}
                        onClick={() => setOpen((v) => (v === u.user_id ? null : u.user_id))}
                      >
                        {open === u.user_id ? "Close" : "Complimentary access"}
                      </button>
                    </td>
                  </tr>
                  {open === u.user_id ? (
                    <tr className="adm-subrow">
                      <td colSpan={7} id={`grants-${u.user_id}`}>
                        <GrantsPanel user={u} onChanged={() => void search(lastQuery)} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : null}
    </section>
  );
}

function GrantsPanel({ user, onChanged }: { user: FoundUser; onChanged: () => void }) {
  const tz = localTimeZone();
  const reasonId = useId();
  const endsId = useId();
  const [grants, setGrants] = useState<GrantRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setGrants(
        await run<GrantRow[]>(
          db().from("access_grants").select("*").eq("user_id", user.user_id).order("created_at", { ascending: false }),
        ),
      );
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [user.user_id]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const v = validateGrant(reason, endsAt);
    if (!v.ok) {
      setStatus({ kind: "error", text: v.error });
      return;
    }
    setBusy(true);
    setStatus({ kind: "busy", text: "Granting…" });
    try {
      await run(
        db()
          .from("access_grants")
          .insert({ user_id: user.user_id, reason: v.reason, ends_at: v.ends_at })
          .select("id")
          .single(),
      );
      setReason("");
      setEndsAt("");
      setStatus({ kind: "ok", text: "Complimentary access granted." });
      await load();
      onChanged();
    } catch (err) {
      setStatus({ kind: "error", text: `Not granted: ${errorText(err)}` });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (g: GrantRow) => {
    if (!window.confirm(`Revoke complimentary access for ${user.email ?? "this reader"} (“${g.reason}”)?`)) return;
    setBusy(true);
    setStatus({ kind: "busy", text: "Revoking…" });
    try {
      await run(
        db()
          .from("access_grants")
          .update({ revoked_at: new Date().toISOString() })
          .eq("id", g.id)
          .select("id")
          .single(),
      );
      setStatus({ kind: "ok", text: "Access revoked." });
      await load();
      onChanged();
    } catch (err) {
      setStatus({ kind: "error", text: `Not revoked: ${errorText(err)}` });
    } finally {
      setBusy(false);
    }
  };

  const now = Date.now();
  const label = (g: GrantRow) =>
    g.revoked_at
      ? `Revoked ${formatDate(g.revoked_at)}`
      : grantActive(g, now)
        ? "Active"
        : Date.parse(g.starts_at) > now
          ? "Starts later"
          : "Expired";

  return (
    <div className="adm-grants">
      <h3 className="adm-h4">Complimentary access for {user.email ?? user.user_id}</h3>
      {error ? <Notice kind="error">Couldn't load grants: {error}</Notice> : null}
      {grants === null && !error ? <Loading /> : null}
      {grants && grants.length === 0 ? <p className="pf-muted">No grants yet.</p> : null}
      {grants && grants.length > 0 ? (
        <ul className="adm-grant-list">
          {grants.map((g) => (
            <li key={g.id}>
              <span>
                <strong>{label(g)}</strong> · {g.reason}
              </span>
              <span className="pf-hint">
                From {formatDateTime(g.starts_at)} · {g.ends_at ? `until ${formatDateTime(g.ends_at)}` : "no end date"}
              </span>
              {!g.revoked_at && (g.ends_at === null || Date.parse(g.ends_at) > now) ? (
                <button
                  type="button"
                  className="eu-btn eu-btn--ghost eu-btn--sm adm-danger"
                  disabled={busy}
                  onClick={() => void revoke(g)}
                >
                  Revoke
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <form className="pf-form adm-grant-form" onSubmit={(e) => void create(e)} noValidate>
        <div className="adm-row-2">
          <div className="pf-field">
            <label className="pf-label" htmlFor={reasonId}>
              Reason
            </label>
            <input
              id={reasonId}
              className="pf-input"
              value={reason}
              maxLength={200}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Contributing artist"
              required
            />
          </div>
          <div className="pf-field">
            <label className="pf-label" htmlFor={endsId}>
              Ends ({tz}, optional)
            </label>
            <input
              id={endsId}
              className="pf-input"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </div>
        </div>
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy}>
            Grant complimentary access
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </div>
  );
}
