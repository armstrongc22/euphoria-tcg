/**
 * /admin shell. Admin access takes three steps: the password (signing in), the
 * admin's 7-digit PIN, and a code emailed to the admin mailbox. The checks here
 * are CONVENIENCE ONLY: Postgres (is_admin(): an app_admins row and this sign-in
 * session unlocked by the PIN and the code) and the Worker enforce every
 * privileged read and write. This component just decides what to show.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { api } from "../api";
import { useAuth } from "../auth";
import { Loading, Notice, RequireAuth } from "../ui";
import { errorText, rpc } from "./adminDb";
import {
  CODE_LENGTH,
  PIN_LENGTH,
  cleanCode,
  cleanPin,
  clockTime,
  gateFromStatus,
  weakPin,
  type AdminGate,
  type MyAdminStatus,
} from "./adminLogic";
import { DigitsField, stepError, useNoIndex } from "./kit";

type GateState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: AdminGate; status: Partial<MyAdminStatus> | null };

export function AdminLayout() {
  useNoIndex();
  usePageTitle("Publishing dashboard");
  return (
    <RequireAuth>
      <Gate />
    </RequireAuth>
  );
}

function Gate() {
  const { user, refreshMe } = useAuth();
  const userId = user?.id ?? null;
  const [state, setState] = useState<GateState>({ kind: "loading" });

  const check = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const status = await rpc<MyAdminStatus | null>("my_admin_status");
      setState({ kind: gateFromStatus(status), status });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }, []);

  useEffect(() => {
    if (userId) void check();
  }, [userId, check]);

  // An unlock lasts 8 hours: when it ends, ask for the PIN and a code again.
  const until = state.kind === "admin" ? (state.status?.unlocked_until ?? null) : null;
  useEffect(() => {
    if (!until) return;
    const ms = Date.parse(until) - Date.now();
    if (!Number.isFinite(ms)) return;
    const t = setTimeout(() => void check(), Math.min(Math.max(ms + 1000, 0), 2_000_000_000));
    return () => clearTimeout(t);
  }, [until, check]);

  // The nav's admin state comes from /api/me: refresh it along with the gate.
  const changed = useCallback(async () => {
    await refreshMe();
    await check();
  }, [refreshMe, check]);

  switch (state.kind) {
    case "loading":
      return <Loading label="Checking access…" />;
    case "error":
      return (
        <div className="pf-page pf-narrow">
          <Notice kind="error">Couldn't check access: {state.message}</Notice>
          <p>
            <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void check()}>
              Try again
            </button>
          </p>
        </div>
      );
    case "denied":
      return (
        <div className="pf-page pf-narrow">
          <p>You don't have access to this page.</p>
        </div>
      );
    case "setup":
      return <SetupStep onUnlocked={changed} />;
    case "unlock":
      return <UnlockStep status={state.status} onUnlocked={changed} />;
    case "admin":
      return <AdminShell until={until} onLocked={changed} />;
  }
}

const SECTIONS: Array<{ to: string; label: string; end?: boolean }> = [
  { to: "/admin", label: "Overview", end: true },
  { to: "/admin/chapters", label: "Chapters" },
  { to: "/admin/blog", label: "Blog" },
  { to: "/admin/structure", label: "Structure" },
  { to: "/admin/subscribers", label: "Subscribers" },
  { to: "/admin/roadmap", label: "Roadmap" },
  { to: "/admin/settings", label: "Settings" },
];

function AdminShell({ until, onLocked }: { until: string | null; onLocked: () => Promise<void> }) {
  const { me } = useAuth();
  const livemode = me?.billing.livemode;
  const [locking, setLocking] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const endsAt = clockTime(until);

  const lock = async () => {
    setLocking(true);
    setLockError(null);
    try {
      await api.adminLock();
      await onLocked();
    } catch (e) {
      setLockError(`Couldn't lock: ${errorText(e)}`);
      setLocking(false);
    }
  };

  return (
    <div className="pf-page adm">
      <header className="adm-head">
        <div>
          <p className="pf-eyebrow">Admin</p>
          <h1 className="adm-head__title">Publishing dashboard</h1>
        </div>
        <div className="adm-head__side">
          {livemode === undefined ? null : (
            <span className={`adm-mode adm-mode--${livemode ? "live" : "test"}`}>
              {livemode ? "Live mode" : "Test mode"}
            </span>
          )}
          {endsAt ? <span className="pf-hint">Unlocked until {endsAt}</span> : null}
          <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={locking} onClick={() => void lock()}>
            {locking ? "Locking…" : "Lock"}
          </button>
        </div>
      </header>
      {lockError ? <Notice kind="error">{lockError}</Notice> : null}
      <nav className="adm-subnav" aria-label="Dashboard sections">
        {SECTIONS.map((s) => (
          <NavLink
            key={s.to}
            to={s.to}
            end={s.end}
            className={({ isActive }) => `adm-subnav__link${isActive ? " is-active" : ""}`}
          >
            {s.label}
          </NavLink>
        ))}
      </nav>
      <div className="adm-body">
        <Outlet />
      </div>
    </div>
  );
}

// ── The PIN and the emailed code ─────────────────────────────────────────────

function Steps({ current }: { current: 2 | 3 }) {
  const steps = ["Password", "PIN", "Emailed code"];
  return (
    <ol className="adm-steps" aria-label="Admin sign-in steps">
      {steps.map((label, i) => (
        <li
          key={label}
          className={i + 1 < current ? "is-done" : undefined}
          aria-current={i + 1 === current ? "step" : undefined}
        >
          {i + 1}. {label}
        </li>
      ))}
    </ol>
  );
}

/** First time: an emailed code proves the mailbox, then the admin chooses the PIN. */
function SetupStep({ onUnlocked }: { onUnlocked: () => Promise<void> }) {
  const [sent, setSent] = useState<{ to: string | null } | null>(null);
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const send = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.adminSetupCode();
      setSent({ to: r.to });
      setCode("");
    } catch (e) {
      setMessage(stepError(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const c = cleanCode(code);
    const p = cleanPin(pin);
    if (!c) return setMessage(`Enter the ${CODE_LENGTH}-digit code from the email.`);
    if (!p) return setMessage(`Choose a PIN of exactly ${PIN_LENGTH} digits.`);
    if (weakPin(p)) return setMessage("That PIN is too easy to guess. Avoid one repeated digit and runs like 1234567.");
    if (again !== pin) return setMessage("The two PINs don't match.");
    setBusy(true);
    setMessage(null);
    try {
      await api.adminSetupPin(c, p);
      await onUnlocked();
    } catch (err) {
      setMessage(stepError(err));
      setBusy(false);
    }
  };

  return (
    <div className="pf-page pf-narrow adm-mfa">
      <p className="pf-eyebrow">Admin</p>
      <h1 className="pf-title">Set your admin PIN</h1>
      <p className="pf-lede">
        The publishing dashboard opens in three steps: your password, a {PIN_LENGTH}-digit PIN you choose now, and a
        code emailed to the admin mailbox each time you unlock.
      </p>
      {message ? <Notice kind="error">{message}</Notice> : null}
      {sent === null ? (
        <div className="pf-panel adm-unlock">
          <p>First, a setup code goes to the admin mailbox, to prove it's you.</p>
          <div className="pf-actions">
            <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy} onClick={() => void send()}>
              {busy ? "Sending…" : "Email the setup code"}
            </button>
          </div>
        </div>
      ) : (
        <div className="pf-panel adm-unlock">
          <p>
            We sent an {CODE_LENGTH}-digit code to <b>{sent.to ?? "the admin mailbox"}</b>. It works once, in this
            browser, for 10 minutes.
          </p>
          <form className="pf-form" onSubmit={(e) => void submit(e)} noValidate>
            <DigitsField
              label="Code from the email"
              name="admin-code"
              value={code}
              onChange={setCode}
              length={CODE_LENGTH}
              autoComplete="one-time-code"
            />
            <DigitsField
              label={`New PIN (${PIN_LENGTH} digits)`}
              name="admin-new-pin"
              value={pin}
              onChange={setPin}
              length={PIN_LENGTH}
              secret
            />
            <DigitsField
              label="Repeat the new PIN"
              name="admin-new-pin-again"
              value={again}
              onChange={setAgain}
              length={PIN_LENGTH}
              secret
            />
            <div className="pf-actions">
              <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy}>
                {busy ? "Saving…" : "Set the PIN and open the dashboard"}
              </button>
            </div>
          </form>
          <p className="pf-hint">
            No email? Check spam, then{" "}
            <button type="button" className="pf-link-btn" disabled={busy} onClick={() => void send()}>
              send a new code
            </button>{" "}
            (one a minute).
          </p>
          <p className="pf-hint">
            Keep the PIN apart from your password. Five wrong PINs lock it for 15 minutes; a forgotten PIN is reset from
            the Supabase SQL editor.
          </p>
        </div>
      )}
    </div>
  );
}

/** Every session: the PIN, then the code it sends to the admin mailbox. */
function UnlockStep({
  status,
  onUnlocked,
}: {
  status: Partial<MyAdminStatus> | null;
  onUnlocked: () => Promise<void>;
}) {
  const [phase, setPhase] = useState<{ kind: "pin" } | { kind: "code"; to: string | null }>({ kind: "pin" });
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lockedUntil =
    status?.pin_locked_until && Date.parse(status.pin_locked_until) > Date.now() ? status.pin_locked_until : null;

  const sendPin = async (e: FormEvent) => {
    e.preventDefault();
    const p = cleanPin(pin);
    if (!p) return setMessage(`Your PIN is ${PIN_LENGTH} digits.`);
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.adminUnlockPin(p);
      setPin("");
      setCode("");
      setPhase({ kind: "code", to: r.to });
    } catch (err) {
      setMessage(stepError(err));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (e: FormEvent) => {
    e.preventDefault();
    const c = cleanCode(code);
    if (!c) return setMessage(`Enter the ${CODE_LENGTH}-digit code from the email.`);
    setBusy(true);
    setMessage(null);
    try {
      await api.adminUnlockCode(c);
      await onUnlocked();
    } catch (err) {
      setMessage(stepError(err));
      setBusy(false);
    }
  };

  return (
    <div className="pf-page pf-narrow adm-mfa">
      <p className="pf-eyebrow">Admin</p>
      <h1 className="pf-title">Unlock the dashboard</h1>
      <Steps current={phase.kind === "pin" ? 2 : 3} />
      {lockedUntil && phase.kind === "pin" ? (
        <Notice kind="error">Too many wrong PINs. The PIN is locked until {clockTime(lockedUntil)}.</Notice>
      ) : null}
      {message ? <Notice kind="error">{message}</Notice> : null}
      {phase.kind === "pin" ? (
        <div className="pf-panel adm-unlock">
          <p>Enter your admin PIN. A code then goes to the admin mailbox.</p>
          <form className="pf-form" onSubmit={(e) => void sendPin(e)} noValidate>
            <DigitsField label="Admin PIN" name="admin-pin" value={pin} onChange={setPin} length={PIN_LENGTH} secret />
            <div className="pf-actions">
              <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy}>
                {busy ? "Checking…" : "Continue"}
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="pf-panel adm-unlock">
          <p>
            We sent an {CODE_LENGTH}-digit code to <b>{phase.to ?? "the admin mailbox"}</b>. It works once, in this
            browser, for 10 minutes.
          </p>
          <form className="pf-form" onSubmit={(e) => void sendCode(e)} noValidate>
            <DigitsField
              label="Code from the email"
              name="admin-code"
              value={code}
              onChange={setCode}
              length={CODE_LENGTH}
              autoComplete="one-time-code"
            />
            <div className="pf-actions">
              <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy}>
                {busy ? "Unlocking…" : "Unlock"}
              </button>
            </div>
          </form>
          <p className="pf-hint">
            No email? Check spam, or{" "}
            <button
              type="button"
              className="pf-link-btn"
              disabled={busy}
              onClick={() => {
                setMessage(null);
                setPhase({ kind: "pin" });
              }}
            >
              enter the PIN again for a new code
            </button>{" "}
            (one a minute).
          </p>
        </div>
      )}
    </div>
  );
}
