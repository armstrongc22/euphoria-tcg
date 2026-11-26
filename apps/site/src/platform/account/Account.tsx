/**
 * /account — the reader's home: profile, email verification, subscription,
 * billing history, reading progress + bookmarks, preferences.
 *
 * Premium state is DISPLAY ONLY (from GET /api/me); the Worker enforces access.
 * When the Worker is missing (platform_unavailable) the Supabase-backed parts
 * (profile, reading, preferences) keep working and the rest says so calmly.
 */
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { api } from "../api";
import { useAuth } from "../auth";
import { usePublicSettings, useSupportEmail } from "../settings";
import type { Me } from "../types";
import { Badge, Loading, Notice, RequireAuth, chapterLabel, formatDate, formatMoney } from "../ui";
import {
  DEFAULT_PREFS,
  deleteBookmark,
  loadBookmarks,
  loadInvoices,
  loadIsAdminAccount,
  loadReaderPrefs,
  loadRecentProgress,
  saveReaderAccount,
  type BookmarkItem,
  type InvoiceRow,
  type ProgressItem,
  type ReaderPrefs,
} from "./accountDb";
import {
  apiErrorCode,
  invoiceStatusLabel,
  parseDisplayName,
  readerHref,
  safeHttpsUrl,
  showTestModeHint,
  subscriptionView,
  withoutParams,
} from "./accountLogic";
import { SendVerificationButton, checkoutFailure, openBillingPortal, startCheckout } from "./components";

export function AccountHome() {
  usePageTitle("Your account");
  return (
    <RequireAuth>
      <AccountPage />
    </RequireAuth>
  );
}

const ONE_SHOT_PARAMS = ["welcome", "checkout", "session_id"] as const;
type CheckoutPhase = "none" | "activating" | "success" | "pending" | "unconfirmed";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Reads ?welcome / ?checkout once, then strips them from the URL. */
function useOneShotParams(): { welcome: boolean; checkout: string | null } {
  const [params, setParams] = useSearchParams();
  const [initial] = useState(() => ({ welcome: params.get("welcome") === "1", checkout: params.get("checkout") }));
  useEffect(() => {
    if (ONE_SHOT_PARAMS.some((k) => params.has(k))) {
      setParams(withoutParams(params, ONE_SHOT_PARAMS), { replace: true });
    }
    // Strip once on arrival only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return initial;
}

/**
 * Stripe redirects to /account?checkout=success. Pull the subscription from
 * Stripe (the webhook may lag), then poll a few times until /api/me agrees.
 */
function useCheckoutReturn(active: boolean, refreshMe: () => Promise<Me | null>): CheckoutPhase {
  const [phase, setPhase] = useState<CheckoutPhase>(active ? "activating" : "none");
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setPhase("activating");
    void (async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt > 0) await sleep(2000);
        if (cancelled) return;
        try {
          await api.syncBilling();
        } catch (e) {
          const code = apiErrorCode(e);
          if (code === "platform_unavailable" || code === "not_configured") {
            if (!cancelled) setPhase("unconfirmed");
            return;
          }
          // rate_limited / transient: still re-read /api/me below.
        }
        if (cancelled) return;
        const me = await refreshMe();
        if (cancelled) return;
        if (me?.premium.active) {
          setPhase("success");
          return;
        }
      }
      if (!cancelled) setPhase("pending");
    })();
    return () => {
      cancelled = true;
    };
  }, [active, refreshMe]);
  return phase;
}

function AccountPage() {
  const { user, me, meError, refreshMe, signOut } = useAuth();
  const navigate = useNavigate();
  const { settings } = usePublicSettings();
  const premiumName = typeof settings.premium_name === "string" && settings.premium_name.trim() ? settings.premium_name : "EUPHORIA Premium";
  const oneShot = useOneShotParams();
  const checkout = useCheckoutReturn(oneShot.checkout === "success", refreshMe);
  const [prefs, setPrefs] = useState<ReaderPrefs | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [isAdminAccount, setIsAdminAccount] = useState(false);
  const userId = user?.id ?? "";

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    loadReaderPrefs(userId).then(
      (p) => alive && setPrefs(p),
      (e: unknown) => alive && setPrefsError(e instanceof Error ? e.message : "Couldn't load your preferences."),
    );
    loadIsAdminAccount().then(
      (v) => alive && setIsAdminAccount(v),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [userId]);

  if (!user) return null;
  const email = me?.user.email ?? user.email ?? "";
  const meLoadingView = me === null && meError === null;

  function onSignOut(): void {
    navigate("/", { replace: true });
    void signOut();
  }

  return (
    <div className="pf-page acct-page">
      <header className="acct-head">
        <div>
          <p className="pf-eyebrow">EUPHORIA account</p>
          <h1 className="pf-title">{prefs?.display_name ? `Hi, ${prefs.display_name}` : "Your account"}</h1>
        </div>
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      <div className="acct-notices">
        {oneShot.welcome ? (
          <Notice kind="success">
            Welcome to EUPHORIA! Your account is ready, and it also works for the TCG beta.
            {me && !me.emailVerified ? " Check your inbox for a verification email: you'll need it before subscribing." : ""}
          </Notice>
        ) : null}
        {checkout === "activating" ? <Notice kind="info">Payment received — activating your subscription…</Notice> : null}
        {checkout === "success" ? (
          <Notice kind="success">You're subscribed to {premiumName}. Thank you for supporting EUPHORIA!</Notice>
        ) : null}
        {checkout === "pending" ? (
          <Notice kind="warn">
            Payment received. Activation is taking longer than usual; it normally completes within a few minutes. Use
            "Refresh status" below to check again.
          </Notice>
        ) : null}
        {checkout === "unconfirmed" ? (
          <Notice kind="warn">
            Payment received. We can't confirm the activation right now; it will show here once the service is back.
          </Notice>
        ) : null}
        {meError ? (
          <Notice kind="warn">
            {meError} Your profile, reading history and preferences still work; subscription details will be back
            shortly.
          </Notice>
        ) : null}
      </div>

      <div className="acct-grid">
        <section className="pf-panel acct-panel" aria-labelledby="acct-profile">
          <h2 id="acct-profile">Profile</h2>
          <dl className="acct-dl">
            <dt>Email</dt>
            <dd>{email}</dd>
          </dl>
          {prefs ? (
            <DisplayNameForm userId={userId} prefs={prefs} onSaved={setPrefs} />
          ) : prefsError ? (
            <Notice kind="error">{prefsError}</Notice>
          ) : (
            <Loading />
          )}
          <p className="pf-hint acct-gap">Signed in to the same account as the TCG beta.</p>
        </section>

        <section className="pf-panel acct-panel" aria-labelledby="acct-verify">
          <h2 id="acct-verify">Email verification</h2>
          {me ? (
            me.emailVerified ? (
              <p className="acct-status">
                <Badge tone="free">Verified</Badge> <span>{email}</span>
              </p>
            ) : (
              <>
                <p className="acct-status">
                  <Badge tone="neutral">Not verified</Badge>
                </p>
                <p className="pf-muted">
                  Confirm that <strong>{email}</strong> is yours. Verification is required before subscribing.
                </p>
                <SendVerificationButton />
              </>
            )
          ) : meLoadingView ? (
            <Loading />
          ) : (
            <p className="pf-muted">Verification status is unavailable right now.</p>
          )}
        </section>

        <section className="pf-panel acct-panel acct-panel--wide" aria-labelledby="acct-sub">
          <h2 id="acct-sub">Subscription</h2>
          {me ? (
            <SubscriptionPanel me={me} premiumName={premiumName} />
          ) : meLoadingView ? (
            <Loading />
          ) : (
            <p className="pf-muted">Subscription details are unavailable right now. Please try again shortly.</p>
          )}
        </section>

        {me ? (
          <section className="pf-panel acct-panel acct-panel--wide" aria-labelledby="acct-invoices">
            <h2 id="acct-invoices">Billing history</h2>
            <InvoicesPanel userId={userId} livemode={me.billing.livemode} hasCustomer={me.billing.hasCustomer} />
          </section>
        ) : null}

        <section className="pf-panel acct-panel acct-panel--wide" aria-labelledby="acct-reading">
          <h2 id="acct-reading">Reading</h2>
          <ReadingPanel userId={userId} />
        </section>

        <section className="pf-panel acct-panel acct-panel--wide" aria-labelledby="acct-prefs">
          <h2 id="acct-prefs">Preferences</h2>
          {prefs ? (
            <PreferencesForm userId={userId} prefs={prefs} onSaved={setPrefs} />
          ) : prefsError ? (
            <Notice kind="error">{prefsError}</Notice>
          ) : (
            <Loading />
          )}
        </section>

        <AccountFooter isAdminAccount={isAdminAccount} />
      </div>
    </div>
  );
}

// ── Profile ──────────────────────────────────────────────────────────────────

function DisplayNameForm({
  userId,
  prefs,
  onSaved,
}: {
  userId: string;
  prefs: ReaderPrefs;
  onSaved: (p: ReaderPrefs) => void;
}) {
  const id = useId();
  const [value, setValue] = useState(prefs.display_name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setStatus(null);
    const parsed = parseDisplayName(value);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await saveReaderAccount(userId, { display_name: parsed.value });
      onSaved({ ...prefs, display_name: parsed.value });
      setValue(parsed.value ?? "");
      setStatus(parsed.value ? "Display name saved." : "Display name removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save your changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="acct-inline-form" onSubmit={(e) => void onSubmit(e)} noValidate>
      <label className="pf-label" htmlFor={`${id}-name`}>
        Display name
      </label>
      <div className="acct-inline-form__row">
        <input
          id={`${id}-name`}
          className="pf-input"
          type="text"
          autoComplete="nickname"
          maxLength={60}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          disabled={saving}
        />
        <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <span className="pf-hint" id={`${id}-hint`}>
        Optional, up to 40 characters. Leave blank to remove it.
      </span>
      {error ? (
        <span className="acct-error" id={`${id}-error`}>
          {error}
        </span>
      ) : null}
      <p className="acct-send__status" role="status" aria-live="polite">
        {status}
      </p>
    </form>
  );
}

// ── Subscription ─────────────────────────────────────────────────────────────

function SubscriptionPanel({ me, premiumName }: { me: Me; premiumName: string }) {
  const { refreshMe } = useAuth();
  const view = subscriptionView(me.premium, formatDate);
  const [busy, setBusy] = useState<null | "checkout" | "portal" | "refresh">(null);
  const [message, setMessage] = useState<{ kind: "error" | "info" | "success"; text: string } | null>(null);
  const testHint = showTestModeHint(me.billing.livemode, typeof window === "undefined" ? "" : window.location.hostname);

  async function subscribe(): Promise<void> {
    setBusy("checkout");
    setMessage(null);
    try {
      await startCheckout();
    } catch (e) {
      const f = checkoutFailure(e);
      setMessage({ kind: "error", text: f.message });
      if (f.code === "email_not_verified" || f.code === "already_subscribed") void refreshMe();
      setBusy(null);
    }
  }

  async function portal(): Promise<void> {
    setBusy("portal");
    setMessage(null);
    try {
      await openBillingPortal();
    } catch (e) {
      setMessage({ kind: "error", text: checkoutFailure(e).message });
      setBusy(null);
    }
  }

  async function refresh(): Promise<void> {
    setBusy("refresh");
    setMessage(null);
    try {
      await api.syncBilling();
    } catch (e) {
      const code = apiErrorCode(e);
      if (code !== "not_configured") {
        setMessage({ kind: "error", text: checkoutFailure(e).message });
      }
    }
    const next = await refreshMe();
    setBusy(null);
    if (next) setMessage({ kind: "success", text: "Status is up to date." });
  }

  const tone = view.tone === "success" ? "free" : view.tone === "warn" ? "premium" : "neutral";

  return (
    <div className="acct-sub">
      <p className="acct-status">
        <Badge tone={tone}>{view.kind === "none" ? "Free" : premiumName}</Badge>
        <strong>{view.title}</strong>
      </p>
      {view.detail ? <p className="pf-muted">{view.detail}</p> : null}
      {testHint ? (
        <p className="acct-testmode">Test mode: payments here use Stripe test cards and never charge real money.</p>
      ) : null}

      {view.canSubscribe ? (
        me.billing.checkoutEnabled ? (
          me.emailVerified ? null : (
            <p className="pf-muted">
              Verify your email address (see Email verification) before subscribing. It keeps your purchase tied to an
              inbox you control.
            </p>
          )
        ) : (
          <p className="pf-muted">
            Subscriptions aren't open yet. <Link to="/premium">Learn about {premiumName}</Link>.
          </p>
        )
      ) : null}

      <div className="pf-actions acct-gap">
        {view.canSubscribe && me.billing.checkoutEnabled && me.emailVerified ? (
          <button type="button" className="eu-btn eu-btn--purple" onClick={() => void subscribe()} disabled={busy !== null}>
            {busy === "checkout" ? "Opening checkout…" : `Subscribe to ${premiumName}`}
          </button>
        ) : null}
        {me.billing.hasCustomer ? (
          <button type="button" className="eu-btn eu-btn--blue eu-btn--sm" onClick={() => void portal()} disabled={busy !== null}>
            {busy === "portal" ? "Opening…" : "Manage billing"}
          </button>
        ) : null}
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void refresh()} disabled={busy !== null}>
          {busy === "refresh" ? "Refreshing…" : "Refresh status"}
        </button>
      </div>
      <p className="acct-send__status" role="status" aria-live="polite">
        {message && message.kind !== "error" ? message.text : null}
      </p>
      {message?.kind === "error" ? <Notice kind="error">{message.text}</Notice> : null}
      {me.billing.hasCustomer ? (
        <p className="pf-hint">
          Manage billing opens Stripe's secure portal: update your card, download receipts, or cancel (you keep access
          until the end of the paid period).
        </p>
      ) : null}
    </div>
  );
}

function InvoicesPanel({ userId, livemode, hasCustomer }: { userId: string; livemode: boolean; hasCustomer: boolean }) {
  const [rows, setRows] = useState<InvoiceRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    loadInvoices(userId, livemode).then(
      (r) => alive && setRows(r),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [userId, livemode]);

  if (failed) return <p className="pf-muted">Invoices are available in Manage billing.</p>;
  if (!rows) return <Loading />;
  if (rows.length === 0) {
    return (
      <p className="pf-muted">
        No invoices yet.{hasCustomer ? " Receipts are also available in Manage billing." : ""}
      </p>
    );
  }
  return (
    <ul className="acct-list" aria-label="Invoices">
      {rows.map((inv) => {
        const href = safeHttpsUrl(inv.hosted_invoice_url);
        return (
          <li key={inv.stripe_invoice_id} className="acct-list__item">
            <span className="acct-list__main">
              <strong>{formatMoney(inv.total, inv.currency)}</strong>
              <span className="pf-muted"> · {formatDate(inv.paid_at ?? inv.stripe_created_at)}</span>
            </span>
            <span className="acct-list__meta">
              <Badge tone={inv.status === "paid" ? "free" : "neutral"}>{invoiceStatusLabel(inv.status)}</Badge>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="acct-link">
                  View invoice<span className="acct-sr"> (opens in a new tab)</span>
                </a>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// ── Reading ──────────────────────────────────────────────────────────────────

function ReadingPanel({ userId }: { userId: string }) {
  const [progress, setProgress] = useState<ProgressItem[] | null>(null);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([loadRecentProgress(userId), loadBookmarks(userId)]).then(
      ([p, b]) => {
        if (!alive) return;
        setProgress(p);
        setBookmarks(b);
      },
      (e: unknown) => alive && setError(e instanceof Error ? e.message : "Couldn't load your reading history."),
    );
    return () => {
      alive = false;
    };
  }, [userId]);

  async function remove(b: BookmarkItem): Promise<void> {
    setRemoveError(null);
    const before = bookmarks;
    setBookmarks((list) => (list ?? []).filter((x) => x.id !== b.id));
    try {
      await deleteBookmark(userId, b.id);
    } catch (e) {
      setBookmarks(before);
      setRemoveError(e instanceof Error ? e.message : "Couldn't remove that bookmark.");
    }
  }

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!progress || !bookmarks) return <Loading />;

  return (
    <div className="acct-reading">
      <div>
        <h3 className="acct-h3">Continue reading</h3>
        {progress.length === 0 ? (
          <p className="pf-muted">
            Nothing here yet. <Link to="/manga/chapters">Browse the chapters</Link> to start reading.
          </p>
        ) : (
          <ul className="acct-list">
            {progress.map((p) => {
              const label = `${chapterLabel(p.chapter.number)}: ${p.chapter.title}`;
              const total = p.chapter.page_count;
              return (
                <li key={p.chapter.id} className="acct-list__item">
                  <span className="acct-list__main">
                    <strong>{label}</strong>
                    <span className="pf-muted">
                      {p.completedAt ? " · Finished" : total > 0 ? ` · Page ${p.lastPage} of ${total}` : ` · Page ${p.lastPage}`}
                    </span>
                  </span>
                  <Link
                    to={readerHref(p.chapter.slug, p.completedAt ? null : p.lastPage)}
                    className="eu-btn eu-btn--blue eu-btn--sm"
                    aria-label={`${p.completedAt ? "Read again" : "Continue"}: ${label}`}
                  >
                    {p.completedAt ? "Read again" : "Continue"}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div>
        <h3 className="acct-h3">Bookmarks</h3>
        {removeError ? <Notice kind="error">{removeError}</Notice> : null}
        {bookmarks.length === 0 ? (
          <p className="pf-muted">No bookmarks yet. Bookmark a page from the reader to find it here.</p>
        ) : (
          <ul className="acct-list">
            {bookmarks.map((b) => {
              const label = `${chapterLabel(b.chapter.number)}, page ${b.page}`;
              return (
                <li key={b.id} className="acct-list__item">
                  <span className="acct-list__main">
                    <strong>{label}</strong>
                    <span className="pf-muted"> · {b.chapter.title}</span>
                    {b.note ? <span className="acct-note">{b.note}</span> : null}
                  </span>
                  <span className="acct-list__meta">
                    <Link
                      to={readerHref(b.chapter.slug, b.page)}
                      className="eu-btn eu-btn--blue eu-btn--sm"
                      aria-label={`Open bookmark: ${label}`}
                    >
                      Open
                    </Link>
                    <button
                      type="button"
                      className="eu-btn eu-btn--plain eu-btn--sm"
                      onClick={() => void remove(b)}
                      aria-label={`Remove bookmark: ${label}`}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// ── Preferences ──────────────────────────────────────────────────────────────

function PreferencesForm({
  userId,
  prefs,
  onSaved,
}: {
  userId: string;
  prefs: ReaderPrefs;
  onSaved: (p: ReaderPrefs) => void;
}) {
  const id = useId();
  const [viewMode, setViewMode] = useState<ReaderPrefs["view_mode"]>(prefs.view_mode ?? DEFAULT_PREFS.view_mode);
  const [direction, setDirection] = useState<ReaderPrefs["reading_direction"]>(
    prefs.reading_direction ?? DEFAULT_PREFS.reading_direction,
  );
  const [notifyChapters, setNotifyChapters] = useState(prefs.notify_new_chapters);
  const [notifyNews, setNotifyNews] = useState(prefs.notify_news);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    setError(null);
    const patch = {
      view_mode: viewMode,
      reading_direction: direction,
      notify_new_chapters: notifyChapters,
      notify_news: notifyNews,
    };
    try {
      await saveReaderAccount(userId, patch);
      onSaved({ ...prefs, ...patch });
      setStatus("Preferences saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save your changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="pf-form acct-prefs" onSubmit={(e) => void onSubmit(e)}>
      <div className="acct-prefs__row">
        <div className="pf-field">
          <label className="pf-label" htmlFor={`${id}-view`}>
            Default view
          </label>
          <select
            id={`${id}-view`}
            className="pf-select"
            value={viewMode}
            onChange={(e) => setViewMode(e.target.value as ReaderPrefs["view_mode"])}
          >
            <option value="auto">Chapter default</option>
            <option value="paged">Page by page</option>
            <option value="vertical">Vertical scroll</option>
          </select>
        </div>
        <div className="pf-field">
          <label className="pf-label" htmlFor={`${id}-dir`}>
            Reading direction
          </label>
          <select
            id={`${id}-dir`}
            className="pf-select"
            value={direction}
            onChange={(e) => setDirection(e.target.value as ReaderPrefs["reading_direction"])}
          >
            <option value="auto">Chapter default</option>
            <option value="rtl">Right to left (manga)</option>
            <option value="ltr">Left to right</option>
          </select>
        </div>
      </div>
      <fieldset className="acct-fieldset" aria-describedby={`${id}-email-hint`}>
        <legend className="pf-label">Email</legend>
        <label className="pf-check">
          <input type="checkbox" checked={notifyChapters} onChange={(e) => setNotifyChapters(e.target.checked)} />
          <span>Email me when new chapters release</span>
        </label>
        <label className="pf-check">
          <input type="checkbox" checked={notifyNews} onChange={(e) => setNotifyNews(e.target.checked)} />
          <span>Email me EUPHORIA news and announcements</span>
        </label>
        <span className="pf-hint" id={`${id}-email-hint`}>
          Delivery starts when chapter emails launch; we'll keep your choice until then. The Founder List (Kickstarter
          updates) is separate and managed from its own emails.
        </span>
      </fieldset>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="pf-actions">
        <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={saving}>
          {saving ? "Saving…" : "Save preferences"}
        </button>
        <span className="acct-send__status" role="status" aria-live="polite">
          {status}
        </span>
      </div>
    </form>
  );
}

// ── Footer: admin link, deletion ───────────────────────────────────

function AccountFooter({ isAdminAccount }: { isAdminAccount: boolean }) {
  const support = useSupportEmail();
  return (
    <section className="pf-panel acct-panel acct-panel--wide" aria-labelledby="acct-more">
      <h2 id="acct-more">Account</h2>
      {isAdminAccount ? (
        <p>
          <Link to="/admin" className="eu-btn eu-btn--purple eu-btn--sm">
            Admin dashboard
          </Link>
        </p>
      ) : null}
      <p className="pf-muted">
        To delete your account,{" "}
        {support ? (
          <>
            contact <a href={`mailto:${support}`}>{support}</a>
          </>
        ) : (
          "contact us at the support address listed on this site"
        )}
        . Your account is shared with the TCG beta, so deleting it removes access to both.
      </p>
      <p className="acct-legal-links">
        <Link to="/terms">Terms</Link> · <Link to="/privacy">Privacy</Link> ·{" "}
        <Link to="/subscription-terms">Subscription terms</Link>
      </p>
    </section>
  );
}
