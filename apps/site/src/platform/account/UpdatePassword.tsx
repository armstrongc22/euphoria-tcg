/**
 * /account/update-password — choose a new password.
 *
 * Reached from the reset email (supabase-js reads the recovery session from
 * the URL when the client starts and emits PASSWORD_RECOVERY) or by a reader
 * who is already signed in. Without a session the link has expired.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import { Loading, Notice } from "../ui";
import { authErrorFromHash, updatePasswordErrorMessage, validatePasswordPair } from "./accountLogic";
import { Field } from "./components";

export function AccountUpdatePassword() {
  usePageTitle("Set a new password");
  const { ready, session, configured } = useAuth();
  const [recovery, setRecovery] = useState(false);
  const [linkError] = useState(() =>
    typeof window === "undefined" ? null : authErrorFromHash(window.location.hash),
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"form" | "saving" | "done">("form");
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setFormError(null);
    const found = validatePasswordPair(password, confirm);
    setErrors(found);
    if (found.password) return passwordRef.current?.focus();
    if (found.confirm) return confirmRef.current?.focus();
    const client = getSupabaseClient();
    if (!client) return;
    setPhase("saving");
    try {
      const { error } = await client.auth.updateUser({ password });
      if (error) {
        setFormError(updatePasswordErrorMessage(error));
        setPhase("form");
        return;
      }
    } catch {
      setFormError(updatePasswordErrorMessage({ status: 0 }));
      setPhase("form");
      return;
    }
    setPassword("");
    setConfirm("");
    setPhase("done");
  }

  let body;
  if (!configured) {
    body = <Notice kind="warn">Accounts aren't available in this build.</Notice>;
  } else if (!ready) {
    body = <Loading />;
  } else if (phase === "done") {
    body = (
      <>
        <Notice kind="success">Your password has been updated. Use it next time you sign in, here or in the TCG beta.</Notice>
        <div className="pf-actions acct-gap">
          <Link to="/account" className="eu-btn eu-btn--purple">
            Go to your account
          </Link>
        </div>
      </>
    );
  } else if (!session) {
    body = (
      <>
        <Notice kind="warn">
          {linkError
            ? "This password reset link has expired or was already used."
            : "This password reset link has expired, or you're not signed in."}{" "}
          Request a new link and open it on this device.
        </Notice>
        <div className="pf-actions acct-gap">
          <Link to="/account/reset" className="eu-btn eu-btn--purple">
            Send a new reset link
          </Link>
          <Link to="/account/login" className="acct-link">
            Sign in
          </Link>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p className="pf-lede acct-lede">
          {recovery ? "Choose a new password for " : "Change the password for "}
          <strong>{session.user.email}</strong>. It applies to the manga and the TCG beta.
        </p>
        <form className="pf-form acct-form" onSubmit={(e) => void onSubmit(e)} noValidate>
          {formError ? <Notice kind="error">{formError}</Notice> : null}
          <Field
            label="New password"
            type="password"
            name="new-password"
            autoComplete="new-password"
            hint="At least 8 characters."
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            inputRef={(el) => {
              passwordRef.current = el;
            }}
            disabled={phase === "saving"}
            required
          />
          <Field
            label="Confirm new password"
            type="password"
            name="confirm-password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={errors.confirm}
            inputRef={(el) => {
              confirmRef.current = el;
            }}
            disabled={phase === "saving"}
            required
          />
          <div className="pf-actions">
            <button type="submit" className="eu-btn eu-btn--purple" disabled={phase === "saving"}>
              {phase === "saving" ? "Saving…" : "Update password"}
            </button>
          </div>
        </form>
      </>
    );
  }

  return (
    <div className="pf-page acct-page">
      <div className="pf-narrow">
        <p className="pf-eyebrow">EUPHORIA account</p>
        <h1 className="pf-title">Set a new password</h1>
        {body}
      </div>
    </div>
  );
}
