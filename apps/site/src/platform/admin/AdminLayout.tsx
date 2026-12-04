/**
 * /admin shell. The checks here are CONVENIENCE ONLY: Postgres (is_admin():
 * an app_admins row + an aal2 session) and the Worker enforce every privileged
 * read and write. This component just decides what to show.
 */
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import { Loading, Notice, RequireAuth } from "../ui";
import { db, errorText, rpc } from "./adminDb";
import { gateFromStatus, type AdminGate, type MyAdminStatus } from "./adminLogic";
import { useNoIndex } from "./kit";

type GateState = { kind: "loading" } | { kind: "error"; message: string } | { kind: AdminGate };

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
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [state, setState] = useState<GateState>({ kind: "loading" });

  const check = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const status = await rpc<MyAdminStatus | null>("my_admin_status");
      setState({ kind: gateFromStatus(status) });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }, []);

  useEffect(() => {
    if (userId) void check();
  }, [userId, check]);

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
    case "mfa":
      return <MfaStep onVerified={check} />;
    case "admin":
      return <AdminShell />;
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

function AdminShell() {
  const { me } = useAuth();
  const livemode = me?.billing.livemode;
  return (
    <div className="pf-page adm">
      <header className="adm-head">
        <div>
          <p className="pf-eyebrow">Admin</p>
          <h1 className="adm-head__title">Publishing dashboard</h1>
        </div>
        {livemode === undefined ? null : (
          <span className={`adm-mode adm-mode--${livemode ? "live" : "test"}`}>
            {livemode ? "Live mode" : "Test mode"}
          </span>
        )}
      </header>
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

// ── Two-factor step ──────────────────────────────────────────────────────────

interface Enrollment {
  factorId: string;
  qr: string;
  secret: string;
}

type MfaPhase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "setup" }
  | { kind: "enroll"; enrollment: Enrollment }
  | { kind: "challenge"; factors: Array<{ id: string; name: string }> };

function MfaStep({ onVerified }: { onVerified: () => Promise<void> }) {
  const { refreshMe } = useAuth();
  const codeId = useId();
  const [phase, setPhase] = useState<MfaPhase>({ kind: "loading" });
  const [factorId, setFactorId] = useState<string>("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    setMessage(null);
    try {
      const { data, error } = await db().auth.mfa.listFactors();
      if (error || !data) throw new Error(error?.message ?? "Couldn't load your two-factor settings.");
      const verified = (data.totp ?? []).filter((f) => f.status === "verified");
      if (verified.length > 0) {
        const factors = verified.map((f, i) => ({ id: f.id, name: f.friendly_name || `Authenticator ${i + 1}` }));
        setFactorId(factors[0]?.id ?? "");
        setPhase({ kind: "challenge", factors });
      } else {
        setPhase({ kind: "setup" });
      }
    } catch (e) {
      setPhase({ kind: "error", message: errorText(e) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const startEnroll = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const mfa = db().auth.mfa;
      // Clear any half-finished enrolment left from an earlier attempt.
      const listed = await mfa.listFactors();
      for (const f of listed.data?.all ?? []) {
        if (f.factor_type === "totp" && f.status === "unverified") {
          const { error } = await mfa.unenroll({ factorId: f.id });
          if (error) throw new Error(`Couldn't clear an unfinished setup: ${error.message}`);
        }
      }
      const { data, error } = await mfa.enroll({
        factorType: "totp",
        issuer: "EUPHORIA",
        friendlyName: `EUPHORIA admin ${new Date().toISOString().slice(0, 16)}`,
      });
      if (error || !data) throw new Error(error?.message ?? "Couldn't start two-factor setup.");
      setFactorId(data.id);
      setCode("");
      setPhase({ kind: "enroll", enrollment: { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret } });
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    const clean = code.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) {
      setMessage("Enter the 6-digit code from your authenticator app.");
      return;
    }
    if (!factorId) return;
    setBusy(true);
    setMessage(null);
    try {
      const client = db();
      const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code: clean });
      if (error) throw new Error(error.message || "That code didn't work. Try the newest code.");
      await client.auth.refreshSession();
      await refreshMe();
      await onVerified();
    } catch (err) {
      setMessage(errorText(err));
      setBusy(false);
    }
  };

  const codeForm = (
    <form className="pf-form" onSubmit={(e) => void verify(e)} noValidate>
      <label className="pf-field" htmlFor={codeId}>
        <span>6-digit code</span>
        <input
          id={codeId}
          className="pf-input adm-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          maxLength={7}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
        />
      </label>
      <div className="pf-actions">
        <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={busy}>
          {busy ? "Verifying…" : "Verify"}
        </button>
      </div>
    </form>
  );

  return (
    <div className="pf-page pf-narrow adm-mfa">
      <p className="pf-eyebrow">Admin</p>
      <h1 className="pf-title">Two-factor verification</h1>
      <p className="pf-lede">The publishing dashboard requires two-factor authentication for this session.</p>
      {message ? <Notice kind="error">{message}</Notice> : null}
      {phase.kind === "loading" ? <Loading /> : null}
      {phase.kind === "error" ? (
        <>
          <Notice kind="error">{phase.message}</Notice>
          <p>
            <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void load()}>
              Try again
            </button>
          </p>
        </>
      ) : null}
      {phase.kind === "setup" ? (
        <div className="pf-panel">
          <p>Set up an authenticator app (such as 1Password, Authy or Google Authenticator) to continue.</p>
          <button
            type="button"
            className="eu-btn eu-btn--purple eu-btn--sm"
            disabled={busy}
            onClick={() => void startEnroll()}
          >
            {busy ? "Starting…" : "Set up two-factor"}
          </button>
        </div>
      ) : null}
      {phase.kind === "enroll" ? (
        <div className="pf-panel adm-enroll">
          <p>1. Scan this QR code with your authenticator app.</p>
          <img
            className="adm-qr"
            src={phase.enrollment.qr}
            alt="QR code for adding EUPHORIA to your authenticator app"
            width={200}
            height={200}
          />
          <p className="pf-hint">
            Can't scan? Enter this setup key manually: <code className="adm-secret">{phase.enrollment.secret}</code>
          </p>
          <p>2. Enter the 6-digit code the app shows.</p>
          {codeForm}
          <p className="pf-hint">
            <button type="button" className="pf-link-btn" disabled={busy} onClick={() => void startEnroll()}>
              Start over with a new key
            </button>
          </p>
        </div>
      ) : null}
      {phase.kind === "challenge" ? (
        <div className="pf-panel">
          {phase.factors.length > 1 ? (
            <label className="pf-field">
              <span>Authenticator</span>
              <select className="pf-select" value={factorId} onChange={(e) => setFactorId(e.target.value)}>
                {phase.factors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <p>Enter the code from your authenticator app.</p>
          {codeForm}
        </div>
      ) : null}
    </div>
  );
}
