/**
 * /account/verify?token=… — confirms the address from the verification email.
 *
 * Never auto-submits: mail scanners prefetch links, so the token is only spent
 * when a person presses "Confirm my email" (a POST to the Worker).
 */
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { api, errorMessage } from "../api";
import { useAuth } from "../auth";
import { Notice } from "../ui";
import { apiErrorCode, apiErrorStatus } from "./accountLogic";
import { SendVerificationButton } from "./components";

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

type Phase =
  | { kind: "idle" }
  | { kind: "confirming" }
  | { kind: "done" }
  | { kind: "expired" }
  | { kind: "error"; message: string };

export function AccountVerify() {
  usePageTitle("Verify email");
  const { user, refreshMe } = useAuth();
  const [params, setParams] = useSearchParams();
  const token = params.get("token") ?? "";
  const [phase, setPhase] = useState<Phase>(() =>
    token !== "" && !TOKEN_RE.test(token) ? { kind: "expired" } : { kind: "idle" },
  );

  async function confirm(): Promise<void> {
    setPhase({ kind: "confirming" });
    try {
      await api.confirmVerification(token);
      setPhase({ kind: "done" });
      // The token is spent; keep it out of history and referrers.
      setParams({}, { replace: true });
      if (user) await refreshMe();
    } catch (e) {
      const code = apiErrorCode(e);
      if (apiErrorStatus(e) === 410 || code === "invalid_or_expired" || code === "invalid_token") {
        setPhase({ kind: "expired" });
        setParams({}, { replace: true });
      } else {
        setPhase({ kind: "error", message: errorMessage(e) });
      }
    }
  }

  let body;
  if (phase.kind === "done") {
    body = (
      <>
        <Notice kind="success">Your email is confirmed. Thanks!</Notice>
        <div className="pf-actions acct-gap">
          {user ? (
            <Link to="/account" className="eu-btn eu-btn--purple">
              Go to your account
            </Link>
          ) : (
            <Link to="/account/login" className="eu-btn eu-btn--purple">
              Sign in
            </Link>
          )}
          <Link to="/premium" className="eu-btn eu-btn--plain">
            See Premium
          </Link>
        </div>
      </>
    );
  } else if (phase.kind === "expired") {
    body = (
      <>
        <Notice kind="warn">
          This verification link has expired or was already used. Links work once and last 24 hours.
        </Notice>
        {user ? (
          <div className="acct-gap">
            <SendVerificationButton label="Send a new link" />
          </div>
        ) : (
          <p className="acct-alt">
            <Link to="/account/login?next=%2Faccount">Sign in</Link> to send a new link from your account page.
          </p>
        )}
      </>
    );
  } else if (token === "") {
    body = (
      <>
        <Notice kind="warn">This link is missing its verification code. Open the link from your email again.</Notice>
        {user ? (
          <div className="acct-gap">
            <SendVerificationButton label="Send a new link" />
          </div>
        ) : null}
      </>
    );
  } else {
    body = (
      <>
        <p className="pf-lede">Press the button to confirm this email address for your EUPHORIA account.</p>
        {phase.kind === "error" ? <Notice kind="error">{phase.message}</Notice> : null}
        <div className="pf-actions acct-gap">
          <button
            type="button"
            className="eu-btn eu-btn--purple"
            onClick={() => void confirm()}
            disabled={phase.kind === "confirming"}
          >
            {phase.kind === "confirming" ? "Confirming…" : "Confirm my email"}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="pf-page acct-page">
      <div className="pf-narrow">
        <p className="pf-eyebrow">EUPHORIA account</p>
        <h1 className="pf-title">Verify your email</h1>
        {body}
      </div>
    </div>
  );
}
