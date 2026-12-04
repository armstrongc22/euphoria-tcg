/**
 * /account/signup — creates the ONE shared EUPHORIA account (manga + TCG beta).
 *
 * Supabase email confirmation is OFF in production, so sign-up returns a
 * session immediately; ownership of the address is proven separately by the
 * site's own verification email (required before checkout). A project with
 * confirmations ON (e.g. staging) returns no session: we then ask the reader
 * to check their email.
 *
 * This never touches the Founder List (interest_signups).
 */
import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { usePageTitle } from "../../usePageTitle";
import { api } from "../api";
import { safeNext, useAuth } from "../auth";
import { usePublicSettings } from "../settings";
import { track } from "../track";
import { Loading, Notice } from "../ui";
import { saveReaderAccount } from "./accountDb";
import {
  isAlreadyRegisteredError,
  isObfuscatedExistingUser,
  isValidEmail,
  parseDisplayName,
  signUpErrorMessage,
  validatePasswordPair,
} from "./accountLogic";
import { CheckField, Field } from "./components";

type FieldName = "email" | "password" | "confirm" | "displayName" | "agree";
type Errors = Partial<Record<FieldName, string>>;
const ORDER: FieldName[] = ["email", "password", "confirm", "displayName", "agree"];

type Phase = "form" | "working" | "check_email" | "exists";

export function AccountSignup() {
  usePageTitle("Create account");
  const { ready, user, configured, signOut } = useAuth();
  // Verification only matters for subscribing: while Premium is off, don't promise an email.
  const { settings } = usePublicSettings();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params.get("next"), "/account?welcome=1");
  const loginHref = `/account/login${params.get("next") ? `?next=${encodeURIComponent(next)}` : ""}`;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [agree, setAgree] = useState(false);
  const [notify, setNotify] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("form");
  const refs = useRef<Partial<Record<FieldName, HTMLInputElement | null>>>({});
  const bind = (name: FieldName) => (el: HTMLInputElement | null) => {
    refs.current[name] = el;
  };

  if (!configured) {
    return (
      <div className="pf-page acct-page">
        <Notice kind="warn">Accounts aren't available in this build.</Notice>
      </div>
    );
  }
  if (!ready) return <Loading />;

  if (phase === "check_email") {
    return (
      <div className="pf-page acct-page">
        <div className="pf-narrow">
          <h1 className="pf-title">Check your email to finish signing up</h1>
          <p className="pf-lede">
            We sent a confirmation link to <strong>{email.trim()}</strong>. Open it on this device to finish creating
            your account, then sign in.
          </p>
          <p className="acct-alt">
            <Link to={loginHref}>Go to sign in</Link>
          </p>
        </div>
      </div>
    );
  }

  if (user && phase === "form") {
    return (
      <div className="pf-page acct-page">
        <div className="pf-narrow">
          <h1 className="pf-title">You're already signed in</h1>
          <p className="pf-lede">
            You're signed in as <strong>{user.email}</strong>. One account covers the manga and the TCG beta.
          </p>
          <div className="pf-actions">
            <Link to="/account" className="eu-btn eu-btn--purple">
              Go to your account
            </Link>
            <button type="button" className="eu-btn eu-btn--plain" onClick={() => void signOut()}>
              Sign out to create a different account
            </button>
          </div>
        </div>
      </div>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setFormError(null);
    const found: Errors = {};
    if (!isValidEmail(email)) found.email = "Enter a valid email address.";
    Object.assign(found, validatePasswordPair(password, confirm));
    const name = parseDisplayName(displayName);
    if (name.error) found.displayName = name.error;
    if (!agree) found.agree = "Please agree to the Terms of Use and Privacy Policy to continue.";
    setErrors(found);
    const first = ORDER.find((k) => found[k]);
    if (first) {
      refs.current[first]?.focus();
      return;
    }

    const client = getSupabaseClient();
    if (!client) return;
    setPhase("working");
    let result: Awaited<ReturnType<typeof client.auth.signUp>>;
    try {
      result = await client.auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: `${window.location.origin}/account?welcome=1` },
      });
    } catch {
      setFormError(signUpErrorMessage({ status: 0 }));
      setPhase("form");
      return;
    }
    const { data, error } = result;
    if (error) {
      if (isAlreadyRegisteredError(error)) {
        setPhase("exists");
        return;
      }
      setFormError(signUpErrorMessage(error));
      setPhase("form");
      return;
    }
    if (isObfuscatedExistingUser(data.user, data.session !== null)) {
      setPhase("exists");
      return;
    }
    if (!data.session || !data.user) {
      setPhase("check_email");
      return;
    }

    // Signed in. Best-effort follow-ups: none of them may block the new account.
    try {
      await saveReaderAccount(data.user.id, {
        display_name: name.value,
        notify_new_chapters: notify,
      });
    } catch {
      /* preferences can be set later from the account page */
    }
    try {
      await api.sendVerification();
    } catch {
      /* the account page offers "Send verification email" */
    }
    track("signup");
    navigate(next, { replace: true });
  }

  const busy = phase === "working";

  return (
    <div className="pf-page acct-page">
      <div className="pf-narrow">
        <p className="pf-eyebrow">EUPHORIA account</p>
        <h1 className="pf-title">Create your account</h1>
        <p className="pf-lede acct-lede">One EUPHORIA account works for the manga and the TCG beta.</p>

        {phase === "exists" ? (
          <Notice kind="warn">
            An account with that email already exists. <Link to={loginHref}>Sign in instead</Link>. If you play the
            TCG beta, use that account. Forgot the password? <Link to="/account/reset">Reset it</Link>.
          </Notice>
        ) : null}

        <form className="pf-form acct-form" onSubmit={(e) => void onSubmit(e)} noValidate>
          {formError ? <Notice kind="error">{formError}</Notice> : null}
          <Field
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (phase === "exists") setPhase("form");
            }}
            error={errors.email}
            inputRef={bind("email")}
            disabled={busy}
            required
          />
          <Field
            label="Password"
            type="password"
            name="new-password"
            autoComplete="new-password"
            hint="At least 8 characters."
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            inputRef={bind("password")}
            disabled={busy}
            required
          />
          <Field
            label="Confirm password"
            type="password"
            name="confirm-password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={errors.confirm}
            inputRef={bind("confirm")}
            disabled={busy}
            required
          />
          <Field
            label={
              <>
                Display name <span className="acct-optional">(optional)</span>
              </>
            }
            type="text"
            name="nickname"
            autoComplete="nickname"
            hint="Up to 40 characters. You can change it later."
            maxLength={60}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            error={errors.displayName}
            inputRef={bind("displayName")}
            disabled={busy}
          />
          <CheckField
            checked={agree}
            onChange={setAgree}
            error={errors.agree}
            inputRef={bind("agree")}
            disabled={busy}
            required
          >
            I agree to the{" "}
            <Link to="/terms" target="_blank">
              Terms of Use<span className="acct-sr"> (opens in a new tab)</span>
            </Link>{" "}
            and{" "}
            <Link to="/privacy" target="_blank">
              Privacy Policy<span className="acct-sr"> (opens in a new tab)</span>
            </Link>
            .
          </CheckField>
          <CheckField checked={notify} onChange={setNotify} disabled={busy}>
            Email me when new chapters release <span className="acct-optional">(optional)</span>
          </CheckField>
          <div className="pf-actions">
            <button type="submit" className="eu-btn eu-btn--purple" disabled={busy}>
              {busy ? "Creating your account…" : "Create account"}
            </button>
          </div>
          <p className="pf-hint">
            {settings.premium_enabled === true
              ? "We'll email you a link to verify your address. Verification is needed before subscribing. "
              : ""}
            The Founder List is separate: joining or leaving it doesn't affect your account.
          </p>
        </form>
        <p className="acct-alt">
          Already have an account (including the TCG beta)? <Link to={loginHref}>Sign in</Link>
        </p>
      </div>
    </div>
  );
}
