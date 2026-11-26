/**
 * /account/reset — request a password-reset email.
 *
 * No account enumeration: whatever Supabase answers (sent, unknown address,
 * per-address rate limit), the reader sees the same confirmation.
 */
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import { Notice } from "../ui";
import { RESET_CONFIRMATION, isValidEmail } from "./accountLogic";
import { Field } from "./components";

export function AccountReset() {
  usePageTitle("Reset password");
  const { configured } = useAuth();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"form" | "sending" | "sent">("form");
  const emailRef = useRef<HTMLInputElement | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!isValidEmail(email)) {
      setError("Enter the email address for your account.");
      emailRef.current?.focus();
      return;
    }
    setError(null);
    const client = getSupabaseClient();
    if (!client) return;
    setPhase("sending");
    try {
      await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/account/update-password`,
      });
    } catch {
      /* same message regardless: never reveal whether an address has an account */
    }
    setPhase("sent");
  }

  return (
    <div className="pf-page acct-page">
      <div className="pf-narrow">
        <p className="pf-eyebrow">EUPHORIA account</p>
        <h1 className="pf-title">Reset your password</h1>
        {!configured ? (
          <Notice kind="warn">Accounts aren't available in this build.</Notice>
        ) : phase === "sent" ? (
          <>
            <Notice kind="success">{RESET_CONFIRMATION}</Notice>
            <p className="acct-alt">
              <Link to="/account/login">Back to sign in</Link>
            </p>
          </>
        ) : (
          <>
            <p className="pf-lede acct-lede">
              Enter the email you use for EUPHORIA (the manga or the TCG beta). We'll send you a link to choose a new
              password.
            </p>
            <form className="pf-form acct-form" onSubmit={(e) => void onSubmit(e)} noValidate>
              <Field
                label="Email"
                type="email"
                name="email"
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                error={error}
                inputRef={(el) => {
                  emailRef.current = el;
                }}
                disabled={phase === "sending"}
                required
              />
              <div className="pf-actions">
                <button type="submit" className="eu-btn eu-btn--purple" disabled={phase === "sending"}>
                  {phase === "sending" ? "Sending…" : "Send reset link"}
                </button>
                <Link to="/account/login" className="acct-link">
                  Back to sign in
                </Link>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
