/**
 * Find readers (admin_find_users) and manage Premium granted outside Stripe:
 * complimentary access, gifts, founding members and Substack carry-overs.
 * A grant can name an account, or an email address that is claimed when that
 * reader signs up and verifies it (admin_grant_access / admin_import_grants).
 * Paid subscriptions are managed in Stripe, never here.
 */
import { Fragment, useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { formatDate, formatDateTime, Loading, Notice } from "../ui";
import type { GrantKind } from "../types";
import {
  GRANT_KINDS,
  chunk,
  grantActive,
  grantKindLabel,
  localTimeZone,
  parseGrantCsv,
  subscriptionEndNote,
  validateEmailGrant,
  validateGrant,
  type GrantImportRow,
} from "./adminLogic";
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
  /** The billing portal's cancellation date. Absent until the admin_find_users cancel_at fix is applied. */
  cancel_at?: string | null;
  has_active_grant: boolean;
}

interface GrantRow {
  id: string;
  user_id: string | null;
  email: string | null;
  kind: GrantKind;
  reference: string | null;
  claimed_at: string | null;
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
        Here you can look readers up and give or revoke Premium outside Stripe: complimentary access, gifts,
        founding memberships and Substack carry-overs.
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
                <th scope="col">Granted</th>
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
                      {(() => {
                        const end = u.subscription_status ? subscriptionEndNote(u) : null;
                        return end?.at ? (
                          <span className="adm-sub">
                            {end.label} {formatDate(end.at)}
                          </span>
                        ) : null;
                      })()}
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
                        {open === u.user_id ? "Close" : "Grants"}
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

      <EmailGrant onChanged={() => void search(lastQuery)} />
      <ImportGrants onChanged={() => void search(lastQuery)} />
      <WaitingGrants />
    </section>
  );
}

function KindSelect({ id, value, onChange }: { id: string; value: GrantKind; onChange: (k: GrantKind) => void }) {
  const hint = GRANT_KINDS.find((k) => k.kind === value)?.hint ?? "";
  return (
    <div className="pf-field">
      <label className="pf-label" htmlFor={id}>
        Kind
      </label>
      <select id={id} className="pf-select" value={value} onChange={(e) => onChange(e.target.value as GrantKind)}>
        {GRANT_KINDS.map((k) => (
          <option key={k.kind} value={k.kind}>
            {k.label}
          </option>
        ))}
      </select>
      <span className="pf-hint">{hint}</span>
    </div>
  );
}

/** Give Premium to an email address, with or without an account yet. */
function EmailGrant({ onChanged }: { onChanged: () => void }) {
  const tz = localTimeZone();
  const ids = { email: useId(), kind: useId(), reason: useId(), ends: useId() };
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<GrantKind>("gift");
  const [reason, setReason] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [status, setStatus] = useState<StatusValue>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = validateEmailGrant(email, kind, reason, endsAt);
    if (!v.ok) {
      setStatus({ kind: "error", text: v.error });
      return;
    }
    setStatus({ kind: "busy", text: "Granting…" });
    try {
      const row = await rpc<GrantRow>("admin_grant_access", {
        p_email: v.email,
        p_kind: kind,
        p_reason: v.reason,
        p_ends_at: v.ends_at,
        p_reference: null,
      });
      setEmail("");
      setReason("");
      setEndsAt("");
      setStatus({
        kind: "ok",
        text: row.user_id
          ? `Granted to ${v.email}'s account.`
          : `Saved. It applies when ${v.email} signs up and verifies that address.`,
      });
      onChanged();
    } catch (err) {
      setStatus({ kind: "error", text: `Not granted: ${errorText(err)}` });
    }
  };

  return (
    <section className="adm-grants adm-gap-top" aria-labelledby="adm-email-grant-h">
      <h3 id="adm-email-grant-h" className="adm-h3">
        Give Premium by email
      </h3>
      <p className="pf-muted">
        For gifts and founding members, including people who haven't signed up yet: the grant waits for an account
        with that verified email address, and never unlocks anything before then.
      </p>
      <form className="pf-form adm-grant-form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="adm-row-2">
          <div className="pf-field">
            <label className="pf-label" htmlFor={ids.email}>
              Email
            </label>
            <input
              id={ids.email}
              className="pf-input"
              type="email"
              value={email}
              maxLength={320}
              autoComplete="off"
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <KindSelect id={ids.kind} value={kind} onChange={setKind} />
          <div className="pf-field">
            <label className="pf-label" htmlFor={ids.reason}>
              Reason
            </label>
            <input
              id={ids.reason}
              className="pf-input"
              value={reason}
              maxLength={200}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Gift from a reader"
              required
            />
          </div>
          <div className="pf-field">
            <label className="pf-label" htmlFor={ids.ends}>
              Ends ({tz}{kind === "substack_migration" ? "" : ", optional"})
            </label>
            <input
              id={ids.ends}
              className="pf-input"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </div>
        </div>
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={status?.kind === "busy"}>
            Grant Premium
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </section>
  );
}

const IMPORT_BATCH = 500;

/** Import a list (a Substack export prepared as CSV, a backer list) in one go. */
function ImportGrants({ onChanged }: { onChanged: () => void }) {
  const ids = { kind: useId(), reason: useId(), file: useId() };
  const [kind, setKind] = useState<GrantKind>("substack_migration");
  const [reason, setReason] = useState("Paid subscriber on Substack");
  const [parsed, setParsed] = useState<{ name: string; rows: GrantImportRow[]; problems: Array<{ line: number; error: string }> } | null>(
    null,
  );
  const [status, setStatus] = useState<StatusValue>(null);
  const [report, setReport] = useState<string[]>([]);

  const onFile = async (file: File | undefined) => {
    setReport([]);
    setStatus(null);
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setParsed(null);
      setStatus({ kind: "error", text: "That file is over 5 MB. Split it into smaller files." });
      return;
    }
    const text = await file.text();
    setParsed({ name: file.name, ...parseGrantCsv(text, { requireEnd: kind === "substack_migration" }) });
  };

  const submit = async () => {
    if (!parsed || parsed.rows.length === 0) return;
    const r = reason.trim();
    if (!r || r.length > 200) {
      setStatus({ kind: "error", text: "Give a reason (up to 200 characters)." });
      return;
    }
    if (kind === "substack_migration" && parsed.rows.some((row) => row.ends_at === null)) {
      setStatus({ kind: "error", text: "Every Substack row needs an end date." });
      return;
    }
    const totals = { created: 0, updated: 0, linked: 0 };
    const problems: string[] = [];
    try {
      const batches = chunk(parsed.rows, IMPORT_BATCH);
      for (const [b, rows] of batches.entries()) {
        setStatus({ kind: "busy", text: `Importing ${b * IMPORT_BATCH + 1}–${b * IMPORT_BATCH + rows.length} of ${parsed.rows.length}…` });
        const res = await rpc<{ created: number; updated: number; linked: number; problems: Array<{ row: number; error: string }> }>(
          "admin_import_grants",
          { p_kind: kind, p_reason: r, p_rows: rows },
        );
        totals.created += res.created;
        totals.updated += res.updated;
        totals.linked += res.linked;
        for (const p of res.problems ?? []) problems.push(`${rows[p.row - 1]?.email ?? `row ${p.row}`}: ${p.error}`);
      }
      setStatus({
        kind: "ok",
        text: `${totals.created} new, ${totals.updated} updated; ${totals.linked} already matched a verified account. The rest apply when those readers sign up and verify.`,
      });
      setReport(problems);
      setParsed(null);
      onChanged();
    } catch (err) {
      setStatus({ kind: "error", text: `Import stopped: ${errorText(err)}. Rows already imported are kept; importing the same file again is safe.` });
      setReport(problems);
    }
  };

  return (
    <section className="adm-grants adm-gap-top" aria-labelledby="adm-import-h">
      <h3 id="adm-import-h" className="adm-h3">
        Import a list
      </h3>
      <p className="pf-muted">
        A CSV with a header row: an <code>email</code> column, an <code>ends_at</code> column (a date, or date and time;
        required for Substack subscribers: the day their paid Substack time runs out) and, optionally, a{" "}
        <code>reference</code> column such as the Substack subscriber ID. Importing the same list again updates end dates
        instead of duplicating, and never restores a grant you revoked. Substack carry-overs mean nobody pays twice: when
        a carried-over reader subscribes here, their first payment is taken only when the carried-over time ends.
      </p>
      <div className="adm-row-2">
        <KindSelect id={ids.kind} value={kind} onChange={(k) => { setKind(k); setParsed(null); }} />
        <div className="pf-field">
          <label className="pf-label" htmlFor={ids.reason}>
            Reason
          </label>
          <input id={ids.reason} className="pf-input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      <div className="pf-actions">
        <label className={`eu-btn eu-btn--plain eu-btn--sm adm-file-btn${status?.kind === "busy" ? " is-disabled" : ""}`}>
          Choose CSV file
          <input
            id={ids.file}
            className="adm-visually-hidden"
            type="file"
            accept=".csv,text/csv"
            disabled={status?.kind === "busy"}
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        {parsed ? (
          <button
            type="button"
            className="eu-btn eu-btn--purple eu-btn--sm"
            disabled={parsed.rows.length === 0 || status?.kind === "busy"}
            onClick={() => void submit()}
          >
            Import {parsed.rows.length} {grantKindLabel(kind).toLowerCase()} grant{parsed.rows.length === 1 ? "" : "s"}
          </button>
        ) : null}
        <LiveStatus status={status} />
      </div>
      {parsed ? (
        <p className="pf-hint">
          {parsed.name}: {parsed.rows.length} row{parsed.rows.length === 1 ? "" : "s"} ready
          {parsed.problems.length ? `, ${parsed.problems.length} skipped` : ""}.
        </p>
      ) : null}
      {parsed && parsed.problems.length > 0 ? (
        <ul className="adm-problems">
          {parsed.problems.slice(0, 50).map((p) => (
            <li key={p.line}>
              Line {p.line}: {p.error}
            </li>
          ))}
          {parsed.problems.length > 50 ? <li>…and {parsed.problems.length - 50} more.</li> : null}
        </ul>
      ) : null}
      {report.length > 0 ? (
        <ul className="adm-problems">
          {report.slice(0, 50).map((t) => (
            <li key={t}>{t}</li>
          ))}
          {report.length > 50 ? <li>…and {report.length - 50} more.</li> : null}
        </ul>
      ) : null}
    </section>
  );
}

/** Grants made to an email address nobody has verified yet. */
function WaitingGrants() {
  const [rows, setRows] = useState<GrantRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusValue>(null);

  const load = useCallback(async () => {
    try {
      setRows(
        await run<GrantRow[]>(
          db()
            .from("access_grants")
            .select("*")
            .is("user_id", null)
            .is("revoked_at", null)
            .order("created_at", { ascending: false })
            .limit(100),
        ),
      );
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (g: GrantRow) => {
    if (!window.confirm(`Withdraw the ${grantKindLabel(g.kind).toLowerCase()} grant for ${g.email ?? "this address"}?`)) return;
    setStatus({ kind: "busy", text: "Withdrawing…" });
    try {
      await run(db().from("access_grants").update({ revoked_at: new Date().toISOString() }).eq("id", g.id).select("id").single());
      setStatus({ kind: "ok", text: "Withdrawn." });
      await load();
    } catch (err) {
      setStatus({ kind: "error", text: `Not withdrawn: ${errorText(err)}` });
    }
  };

  return (
    <section className="adm-grants adm-gap-top" aria-labelledby="adm-waiting-h">
      <div className="pf-actions">
        <h3 id="adm-waiting-h" className="adm-h3">
          Waiting for sign-up
        </h3>
        <button type="button" className="pf-link-btn" onClick={() => void load()}>
          Refresh
        </button>
        <LiveStatus status={status} />
      </div>
      {error ? <Notice kind="error">Couldn't load: {error}</Notice> : null}
      {rows === null && !error ? <Loading /> : null}
      {rows && rows.length === 0 ? <p className="pf-muted">No grants are waiting.</p> : null}
      {rows && rows.length > 0 ? (
        <ul className="adm-grant-list">
          {rows.map((g) => (
            <li key={g.id}>
              <span>
                <strong>{g.email}</strong> · {grantKindLabel(g.kind)} · {g.reason}
              </span>
              <span className="pf-hint">
                {g.ends_at ? `Until ${formatDateTime(g.ends_at)}` : "No end date"}
                {g.reference ? ` · ref ${g.reference}` : ""}
                {g.ends_at && Date.parse(g.ends_at) <= Date.now() ? " · expired unclaimed" : ""}
              </span>
              <button
                type="button"
                className="eu-btn eu-btn--ghost eu-btn--sm adm-danger"
                disabled={status?.kind === "busy"}
                onClick={() => void revoke(g)}
              >
                Withdraw
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {rows && rows.length === 100 ? <p className="pf-hint">Showing the 100 newest.</p> : null}
    </section>
  );
}

function GrantsPanel({ user, onChanged }: { user: FoundUser; onChanged: () => void }) {
  const tz = localTimeZone();
  const reasonId = useId();
  const endsId = useId();
  const kindId = useId();
  const [grants, setGrants] = useState<GrantRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<GrantKind>("complimentary");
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
    if (kind === "substack_migration" && v.ends_at === null) {
      setStatus({ kind: "error", text: "Substack subscribers need an end date: the day their paid Substack time runs out." });
      return;
    }
    setBusy(true);
    setStatus({ kind: "busy", text: "Granting…" });
    try {
      await run(
        db()
          .from("access_grants")
          .insert({ user_id: user.user_id, kind, reason: v.reason, ends_at: v.ends_at, claimed_at: new Date().toISOString() })
          .select("id")
          .single(),
      );
      setReason("");
      setEndsAt("");
      setStatus({ kind: "ok", text: `${grantKindLabel(kind)} granted.` });
      await load();
      onChanged();
    } catch (err) {
      setStatus({ kind: "error", text: `Not granted: ${errorText(err)}` });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (g: GrantRow) => {
    if (!window.confirm(`Revoke ${grantKindLabel(g.kind).toLowerCase()} for ${user.email ?? "this reader"} (“${g.reason}”)?`)) return;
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
      <h3 className="adm-h4">Premium grants for {user.email ?? user.user_id}</h3>
      {error ? <Notice kind="error">Couldn't load grants: {error}</Notice> : null}
      {grants === null && !error ? <Loading /> : null}
      {grants && grants.length === 0 ? <p className="pf-muted">No grants yet.</p> : null}
      {grants && grants.length > 0 ? (
        <ul className="adm-grant-list">
          {grants.map((g) => (
            <li key={g.id}>
              <span>
                <strong>{label(g)}</strong> · {grantKindLabel(g.kind)} · {g.reason}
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
          <KindSelect id={kindId} value={kind} onChange={setKind} />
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
              Ends ({tz}{kind === "substack_migration" ? "" : ", optional"})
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
            Grant Premium
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </div>
  );
}
