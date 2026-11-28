/**
 * Small pieces shared by the account pages and the Premium page: accessible
 * form fields, the "send verification email" action, and the Stripe redirects.
 */
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { api, ApiError, errorMessage } from "../api";
import { useAuth } from "../auth";
import { track } from "../track";
import type { Plan } from "../types";
import { apiErrorCode, checkoutErrorMessage, safeHttpsUrl } from "./accountLogic";
import "./account.css";

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "className" | "aria-invalid" | "aria-describedby">;

/** Labelled input with hint + error wired through aria-describedby / aria-invalid. */
export function Field({
  label,
  hint,
  error,
  inputRef,
  ...input
}: InputProps & {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  inputRef?: (el: HTMLInputElement | null) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="pf-field">
      <label className="pf-label" htmlFor={id}>
        {label}
      </label>
      <input
        {...input}
        ref={inputRef}
        id={id}
        className="pf-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {hint ? (
        <span className="pf-hint" id={hintId}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span className="acct-error" id={errorId}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** Checkbox with its label text; optional error for required boxes. */
export function CheckField({
  checked,
  onChange,
  children,
  error,
  disabled,
  required,
  inputRef,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
  error?: string | null;
  disabled?: boolean;
  required?: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="acct-check">
      <label className="pf-check" htmlFor={id}>
        <input
          ref={inputRef}
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{children}</span>
      </label>
      {error ? (
        <span className="acct-error" id={errorId}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** Assigns window.location to a Worker-provided https URL (Stripe-hosted pages). */
function leaveTo(url: string): void {
  const safe = safeHttpsUrl(url) ?? (url.startsWith("/") && !url.startsWith("//") ? url : null);
  if (!safe) throw new ApiError(502, "bad_redirect", "Couldn't open the payment page. Please try again.");
  window.location.assign(safe);
}

/** Starts Stripe Checkout for a plan. Throws ApiError (email_not_verified, already_subscribed, …). */
export async function startCheckout(plan: Plan = "monthly"): Promise<void> {
  track("cta_click", { cta: "subscribe" });
  const { url } = await api.checkout(plan);
  leaveTo(url);
}

/** Opens the Stripe billing portal. */
export async function openBillingPortal(): Promise<void> {
  const { url } = await api.portal();
  leaveTo(url);
}

export function checkoutFailure(e: unknown): { code: string; message: string } {
  const code = apiErrorCode(e);
  return { code, message: checkoutErrorMessage(code, errorMessage(e)) };
}

type SendState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent" }
  | { kind: "already" }
  | { kind: "checking" }
  | { kind: "not_yet" }
  | { kind: "error"; message: string };

/** "Send verification email" + its result, announced politely. */
export function SendVerificationButton({
  label = "Send verification email",
  className = "eu-btn eu-btn--blue eu-btn--sm",
}: {
  label?: string;
  className?: string;
}) {
  const { refreshMe } = useAuth();
  const [state, setState] = useState<SendState>({ kind: "idle" });

  async function send(): Promise<void> {
    setState({ kind: "sending" });
    try {
      const res = await api.sendVerification();
      if (res.alreadyVerified) {
        setState({ kind: "already" });
        await refreshMe();
      } else {
        setState({ kind: "sent" });
      }
    } catch (e) {
      const code = apiErrorCode(e);
      const message =
        code === "not_configured"
          ? "Verification emails aren't available right now. Please try again later."
          : errorMessage(e);
      setState({ kind: "error", message });
    }
  }

  /** Confirmed in another tab? Re-read /api/me (the page updates when it says verified). */
  async function checkAgain(): Promise<void> {
    setState({ kind: "checking" });
    const next = await refreshMe();
    setState(next?.emailVerified ? { kind: "already" } : { kind: "not_yet" });
  }

  const busy = state.kind === "sending" || state.kind === "checking";
  return (
    <div className="acct-send">
      <div className="pf-actions">
        <button type="button" className={className} onClick={() => void send()} disabled={busy}>
          {state.kind === "sending" ? "Sending…" : state.kind === "sent" ? "Send again" : label}
        </button>
        <button type="button" className="pf-link-btn" onClick={() => void checkAgain()} disabled={busy}>
          {state.kind === "checking" ? "Checking…" : "Already confirmed? Check again"}
        </button>
      </div>
      <p className="acct-send__status" role="status" aria-live="polite">
        {state.kind === "sent" &&
          "Check your inbox for a link from EUPHORIA. It expires in 24 hours (look in spam if you don't see it)."}
        {state.kind === "already" && "Your email is verified."}
        {state.kind === "not_yet" && "Not confirmed yet. Open the link in the email, then check again."}
        {state.kind === "error" && state.message}
      </p>
    </div>
  );
}
