/**
 * /premium — the subscription landing page. Name, price labels and benefits are
 * admin settings shown as entered; the only funding message is the mission
 * message (verbatim). The reader picks monthly or yearly (when the Worker sells
 * yearly), then goes to Stripe-hosted Checkout; the Worker re-checks every
 * precondition (premium enabled, verified email, not already subscribed, plan
 * on sale) server-side.
 */
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { useAuth } from "../auth";
import { usePublicSettings } from "../settings";
import { track } from "../track";
import { Loading, Notice } from "../ui";
import { subscribeStep } from "../account/accountLogic";
import { SendVerificationButton, checkoutFailure, openBillingPortal, startCheckout } from "../account/components";
import type { Plan } from "../types";
import { missionText, planChoices, premiumInfo, type PremiumInfo } from "./hubLogic";
import "./pages.css";

const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: "Can I cancel anytime?",
    a: "Yes. Cancel from Manage billing on your account page at any time. You won't be charged again, and your access continues to the end of the period you've already paid for.",
  },
  {
    q: "Who handles my payment?",
    a: "Payments are handled by Stripe on its secure checkout page. Your card details go straight to Stripe and never touch our servers.",
  },
  {
    q: "Will I pay tax?",
    a: "Taxes may apply depending on where you live. Any tax is shown at checkout before you pay.",
  },
  {
    q: "Is this the same account as the TCG beta?",
    a: "Yes. One EUPHORIA account works for the manga and the TCG beta, so sign in with the email and password you already use.",
  },
  {
    q: "Why do I need to verify my email?",
    a: "So your subscription and receipts are tied to an inbox you control. We email you a one-time link; it only takes a moment.",
  },
  {
    q: "What can I read without subscribing?",
    a: "Chapters marked Free are open to everyone, and premium chapters come with free preview pages.",
  },
];

export function Premium() {
  usePageTitle("Premium");
  const { settings, loaded } = usePublicSettings();
  const info = premiumInfo(settings);
  const [params] = useSearchParams();
  const cancelled = params.get("checkout") === "cancelled";

  return (
    <div className="pf-page pf-premium">
      {cancelled ? (
        <div className="pf-premium__notice">
          <Notice kind="info">Checkout was cancelled, and you haven't been charged. Subscribe whenever you're ready.</Notice>
        </div>
      ) : null}

      <section className="pf-premium__hero" aria-labelledby="premium-title">
        <p className="pf-eyebrow">EUPHORIA manga subscription</p>
        <h1 className="pf-title" id="premium-title">
          {info.name}
        </h1>
        {loaded && (info.priceLabel || info.yearlyPriceLabel) ? (
          <p className="pf-premium__price">
            {[info.priceLabel, info.yearlyPriceLabel].filter(Boolean).join(" · ")}
            <span className="pf-premium__price-note">Final price, including any tax, is shown at checkout.</span>
          </p>
        ) : null}
        <p className="pf-lede">Read every EUPHORIA chapter in full, on any device, including subscriber-exclusive releases.</p>
        {info.benefits.length > 0 ? (
          <ul className="pf-premium__benefits">
            {info.benefits.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        ) : null}
        <div className="pf-premium__cta">
          <SubscribePanel info={info} settingsLoaded={loaded} />
        </div>
      </section>

      <section className="pf-section" aria-labelledby="premium-compare">
        <h2 id="premium-compare">What's free, what's Premium</h2>
        <div className="pf-premium__compare">
          <div className="pf-panel">
            <h3>Free</h3>
            <ul>
              <li>Chapters marked Free, in full, with no account needed</li>
              <li>Preview pages of premium chapters</li>
              <li>Reading progress and bookmarks with a free account</li>
            </ul>
          </div>
          <div className="pf-panel pf-premium__compare-premium">
            <h3>{info.name}</h3>
            <ul>
              <li>Everything in Free</li>
              <li>Every premium chapter, in full</li>
              <li>New premium chapters as they release</li>
            </ul>
          </div>
        </div>
        <p className="pf-hint pf-premium__browse">
          <Link to="/manga/chapters">Browse the chapters</Link> to see what's Free and what's Premium.
        </p>
      </section>

      {loaded ? (
        <section className="pf-section" aria-labelledby="premium-mission">
          <h2 id="premium-mission">Why it matters</h2>
          <p className="pf-mission">{missionText(settings)}</p>
        </section>
      ) : null}

      <section className="pf-section pf-medium" aria-labelledby="premium-faq">
        <h2 id="premium-faq">Questions</h2>
        <div className="pf-faq">
          {FAQ.map((item) => (
            <details key={item.q} className="pf-faq__item">
              <summary>{item.q}</summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      <p className="pf-hint pf-premium__legal">
        By subscribing you agree to the <Link to="/subscription-terms">Subscription Terms</Link>, the{" "}
        <Link to="/terms">Terms of Use</Link> and the <Link to="/privacy">Privacy Policy</Link>.
      </p>
    </div>
  );
}

function SubscribePanel({ info, settingsLoaded }: { info: PremiumInfo; settingsLoaded: boolean }) {
  const { ready, user, me, meError, refreshMe } = useAuth();
  const [busy, setBusy] = useState<null | "checkout" | "portal">(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan>("monthly");
  const choices = planChoices(info, me?.billing.plans);
  const chosen = choices.find((c) => c.plan === plan) ?? choices[0];
  const step = subscribeStep({
    settingsLoaded,
    premiumEnabled: info.enabled,
    authReady: ready,
    signedIn: user !== null,
    me,
    meError,
  });

  async function subscribe(): Promise<void> {
    setBusy("checkout");
    setError(null);
    try {
      await startCheckout(chosen.plan);
    } catch (e) {
      const f = checkoutFailure(e);
      setError(f.message);
      setBusy(null);
      if (f.code === "email_not_verified" || f.code === "already_subscribed") void refreshMe();
    }
  }

  async function manage(): Promise<void> {
    setBusy("portal");
    setError(null);
    try {
      await openBillingPortal();
    } catch (e) {
      setError(checkoutFailure(e).message);
      setBusy(null);
    }
  }

  switch (step) {
    case "loading":
      return <Loading label="Checking your subscription…" />;
    case "disabled":
      return (
        <div className="pf-premium__state">
          <p className="pf-premium__soon">Opening soon</p>
          <p className="pf-muted">
            Subscriptions aren't open yet. Join the Founder List to hear the moment they are.
          </p>
          <Link
            to="/manga#kickstarter"
            className="eu-btn eu-btn--purple"
            onClick={() => track("cta_click", { cta: "founder_list" })}
          >
            Join the Founder List
          </Link>
        </div>
      );
    case "signed_out":
      return (
        <div className="pf-premium__state">
          <div className="pf-actions">
            <Link
              to="/account/signup?next=/premium"
              className="eu-btn eu-btn--purple"
              onClick={() => track("cta_click", { cta: "subscribe" })}
            >
              Create an account to subscribe
            </Link>
            <Link to="/account/login?next=/premium" className="eu-btn eu-btn--plain">
              Sign in
            </Link>
          </div>
          <p className="pf-hint">One EUPHORIA account works for the manga and the TCG beta.</p>
        </div>
      );
    case "unavailable":
      return (
        <Notice kind="warn">{meError ?? "Subscriptions are unavailable right now. Please try again shortly."}</Notice>
      );
    case "active": {
      const grant = me?.premium.active && me.premium.source === "grant";
      const paymentIssue = !grant && me?.premium.subscription?.status === "past_due";
      return (
        <div className="pf-premium__state">
          <p className="pf-premium__subscribed">
            {grant
              ? `You have complimentary ${info.name} access.`
              : paymentIssue
                ? "You're subscribed, but your last payment didn't go through. Update your card in Manage billing."
                : "You're subscribed. Thank you!"}
          </p>
          <div className="pf-actions">
            <Link to="/manga/chapters" className="eu-btn eu-btn--purple">
              Start reading
            </Link>
            {me?.billing.hasCustomer ? (
              <button
                type="button"
                className="eu-btn eu-btn--plain"
                onClick={() => void manage()}
                disabled={busy !== null}
              >
                {busy === "portal" ? "Opening…" : "Manage billing"}
              </button>
            ) : null}
            <Link to="/account" className="acct-link pf-premium__link">
              Your account
            </Link>
          </div>
          {error ? <Notice kind="error">{error}</Notice> : null}
        </div>
      );
    }
    case "unverified":
      return (
        <div className="pf-premium__state">
          <p className="pf-muted">
            Verify your email address before subscribing. We sent a link to <strong>{me?.user.email ?? user?.email}</strong>{" "}
            when you signed up; need a new one?
          </p>
          <SendVerificationButton className="eu-btn eu-btn--purple" />
        </div>
      );
    case "ready":
      return (
        <div className="pf-premium__state">
          {choices.length > 1 ? (
            <fieldset className="pf-plans" disabled={busy !== null}>
              <legend className="pf-plans__legend">Choose how you'd like to pay</legend>
              {choices.map((c) => (
                <label key={c.plan} className="pf-plan" data-selected={c.plan === chosen.plan}>
                  <input
                    type="radio"
                    name="premium-plan"
                    value={c.plan}
                    checked={c.plan === chosen.plan}
                    onChange={() => setPlan(c.plan)}
                  />
                  <span className="pf-plan__name">{c.name}</span>
                  {c.priceLabel ? <span className="pf-plan__price">{c.priceLabel}</span> : null}
                </label>
              ))}
            </fieldset>
          ) : null}
          <button
            type="button"
            className="eu-btn eu-btn--purple"
            onClick={() => void subscribe()}
            disabled={busy !== null}
          >
            {busy === "checkout" ? "Opening secure checkout…" : `Subscribe${chosen.priceLabel ? ` · ${chosen.priceLabel}` : ""}`}
          </button>
          <p className="pf-hint">You'll pay on Stripe's secure checkout page. Cancel anytime.</p>
          {error ? <Notice kind="error">{error}</Notice> : null}
        </div>
      );
  }
}
