/** /account/login — email + password sign-in (the same account as the TCG beta). */
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { usePageTitle } from "../../usePageTitle";
import { safeNext, useAuth } from "../auth";
import { Loading, Notice } from "../ui";
import { isValidEmail, signInErrorMessage } from "./accountLogic";
import { Field } from "./components";

export function AccountLogin() {
  usePageTitle("Sign in");
  const { ready, user, configured } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  if (!configured) {
    return (
      <div className="pf-page acct-page">
        <Notice kind="warn">Accounts aren't available in this build.</Notice>
      </div>
    );
  }
  if (!ready) return <Loading />;
  if (user && !busy) return <Navigate to={next} replace />;

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const found: { email?: string; password?: string } = {};
    if (!isValidEmail(email)) found.email = "Enter the email address you signed up with.";
    if (password.length === 0) found.password = "Enter your password.";
    setErrors(found);
    setFormError(null);
    if (found.email) return emailRef.current?.focus();
    if (found.password) return passwordRef.current?.focus();

    const client = getSupabaseClient();
    if (!client) return;
    setBusy(true);
    try {
      const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        setFormError(signInErrorMessage(error));
        setBusy(false);
        return;
      }
    } catch {
      setFormError(signInErrorMessage({ status: 0 }));
      setBusy(false);
      return;
    }
    navigate(next, { replace: true });
  }

  const signupHref = `/account/signup${next !== "/account" ? `?next=${encodeURIComponent(next)}` : ""}`;

  return (
    <div className="pf-page acct-page">
      <div className="pf-narrow">
        <p className="pf-eyebrow">EUPHORIA account</p>
        <h1 className="pf-title">Sign in</h1>
        <p className="pf-lede acct-lede">
          One EUPHORIA account works for the manga and the TCG beta. If you play the beta, sign in with the same email
          and password.
        </p>
        <form className="pf-form acct-form" onSubmit={(e) => void onSubmit(e)} noValidate>
          {formError ? <Notice kind="error">{formError}</Notice> : null}
          <Field
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
            inputRef={(el) => {
              emailRef.current = el;
            }}
            required
          />
          <Field
            label="Password"
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            inputRef={(el) => {
              passwordRef.current = el;
            }}
            required
          />
          <div className="pf-actions">
            <button type="submit" className="eu-btn eu-btn--purple" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <Link to="/account/reset" className="acct-link">
              Forgot your password?
            </Link>
          </div>
        </form>
        <p className="acct-alt">
          New here? <Link to={signupHref}>Create an account</Link>
        </p>
      </div>
    </div>
  );
}
