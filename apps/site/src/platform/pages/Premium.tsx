/**
 * /premium — the subscription landing page. Name, price labels and benefits are
 * admin settings shown as entered; the only funding message is the mission
 * message (verbatim). The reader picks monthly or yearly (when the Worker sells
 * yearly), then goes to Stripe-hosted Checkout; the Worker re-checks every
 * precondition (premium enabled, verified email, not already subscribed, plan
 * on sale) server-side.
 */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { api, type PremiumAvailability } from "../api";
import { useAuth } from "../auth";
import { usePublicSettings } from "../settings";
import { track } from "../track";
import { Loading, Notice, formatDate } from "../ui";
import { GRANT_KIND_LABEL, deferredSubscription, subscribeStep } from "../account/accountLogic";
import { SendVerificationButton, checkoutFailure, openBillingPortal, startCheckout } from "../account/components";
import type { Plan } from "../types";
import { missionText, planChoices, premiumInfo, type PlanChoice, type PremiumInfo } from "./hubLogic";
import "./pages.css";

/** Prices are set in USD before tax; Stripe Checkout localises and adds tax. */
export const TAX_NOTE =
  "Prices are in US dollars, before any tax that applies where you live. Checkout shows your final price, with tax, in your local currency where available, before you pay.";

function faq(info: PremiumInfo): ReadonlyArray<{ q: string; a: string }> {
  return [
  {
    q: "Can I cancel anytime?",
    a: "Yes. Cancel from Manage billing on your account page at any time. You won't be charged again, and your access continues to the end of the period you've already paid for.",
  },
  ...(info.yearlyPriceLabel
    ? [
        {
          q: "What's the difference between Monthly and Annual?",
          a:
            "Only how you pay: both unlock every Premium chapter. Annual is paid once a year" +
            (info.yearlySavingsLabel ? ` (${info.yearlySavingsLabel.toLowerCase()} compared with paying monthly)` : "") +
            ". You can switch between them in Manage billing.",
        },
      ]
    : []),
  {
    q: "Who handles my payment?",
    a: "Payments are handled by Stripe on its secure checkout page. Your card details go straight to Stripe and never touch our servers. Your receipt names the seller of record for your purchase.",
  },
  {
    q: "Can I pay in my own currency?",
    a: "In many countries, yes: checkout shows the price converted from US dollars into your local currency, and says what the conversion includes. Elsewhere you pay in US dollars and your bank converts it.",
  },
  {
    q: "Will I pay tax?",
    a: "Prices are listed before tax. Depending on where you live, tax may be added; checkout shows it, in your local currency where available, before you pay.",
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
}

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
        <div className="pf-premium__intro">
        <p className="pf-eyebrow">EUPHORIA manga subscription</p>
        <h1 className="pf-title" id="premium-title">
          {info.name}
        </h1>
        <p className="pf-lede">Read every EUPHORIA chapter in full, on any device, including subscriber-exclusive releases.</p>
        {loaded && (info.priceLabel || info.yearlyPriceLabel) ? (
          <p className="pf-premium__price">
            <span>
              {[info.priceLabel, info.yearlyPriceLabel].filter(Boolean).join(" · ")}
              {info.yearlyPriceLabel && info.yearlySavingsLabel ? (
                <span className="pf-premium__save">{info.yearlySavingsLabel}</span>
              ) : null}
            </span>
            <span className="pf-premium__price-note">{TAX_NOTE}</span>
          </p>
        ) : null}
        {info.benefits.length > 0 ? (
          <ul className="pf-premium__benefits">
            {info.benefits.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        ) : null}
        </div>
        <div className="pf-premium__cta">
          <SubscribePanel info={info} settingsLoaded={loaded} />
        </div>
      </section>

      <section className="pf-premium__vision" aria-labelledby="premium-vision">
        <div>
          <p className="pf-eyebrow">What you're supporting</p>
          <h2 className="bw-heading" id="premium-vision">
            One universe, made properly
          </h2>
        </div>
        <p className="pf-lede">
          EUPHORIA is being built as a professionally produced multimedia universe: a serialized manga at its heart, a
          trading card game played on the same factions and lore, and a world that grows chapter by chapter.{" "}
          {info.name} is how readers fund the manga directly.
        </p>
        <ul className="pf-premium__pillars">
          <li>
            <strong>The manga</strong>
            <span>Original art, writing and pacing, chapter by chapter, released here first.</span>
          </li>
          <li>
            <strong>The world</strong>
            <span>The same factions, characters and lore drive the story, the cards and the map.</span>
          </li>
          <li>
            <strong>In the open</strong>
            <span>Progress and plans are shared on the blog and the roadmap.</span>
          </li>
        </ul>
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
          {faq(info).map((item) => (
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

function PlanPicker({
  choices,
  chosen,
  onChoose,
  disabled,
}: {
  choices: readonly PlanChoice[];
  chosen: PlanChoice;
  onChoose: (plan: Plan) => void;
  disabled: boolean;
}) {
  if (choices.length < 2) return null;
  return (
    <fieldset className="pf-plans" disabled={disabled}>
      <legend className="pf-plans__legend">Choose how you'd like to pay</legend>
      {choices.map((c) => (
        <label key={c.plan} className="pf-plan" data-selected={c.plan === chosen.plan}>
          <input
            type="radio"
            name="premium-plan"
            value={c.plan}
            checked={c.plan === chosen.plan}
            onChange={() => onChoose(c.plan)}
          />
          <span className="pf-plan__name">{c.name}</span>
          {c.priceLabel ? <span className="pf-plan__price">{c.priceLabel}</span> : null}
          {c.note ? <span className="pf-plan__note">{c.note}</span> : null}
        </label>
      ))}
      <p className="pf-plans__same">Both plans unlock exactly the same Premium chapters.</p>
    </fieldset>
  );
}

/**
 * Asks the Worker whether Premium is sold where the visitor is. undefined while
 * asking; null when it couldn't answer (checkout still enforces it server-side).
 */
function usePremiumAvailability(enabled: boolean): PremiumAvailability | null | undefined {
  const [state, setState] = useState<PremiumAvailability | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.premiumAvailability().then(
      (r) => live && setState(r),
      () => live && setState(null),
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return state;
}

function SubscribePanel({ info, settingsLoaded }: { info: PremiumInfo; settingsLoaded: boolean }) {
  const { ready, user, me, meError, refreshMe } = useAuth();
  const [busy, setBusy] = useState<null | "checkout" | "portal">(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan>("monthly");
  const choices = planChoices(info, me?.billing.plans);
  const chosen = choices.find((c) => c.plan === plan) ?? choices[0];
  const region = usePremiumAvailability(settingsLoaded && info.enabled);
  const step = subscribeStep({
    settingsLoaded,
    premiumEnabled: info.enabled,
    authReady: ready,
    signedIn: user !== null,
    me,
    meError,
    region: settingsLoaded && info.enabled ? region : null,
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
      if (f.code === "email_not_verified" || f.code === "already_subscribed" || f.code === "already_premium") void refreshMe();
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
    case "region_unavailable":
      return (
        <div className="pf-premium__state">
          <p className="pf-premium__soon">Not available here yet</p>
          <p className="pf-muted">
            {region?.message ?? "Premium isn't available in your country yet. Free chapters are open to everyone."}
          </p>
          <Link to="/manga/chapters" className="eu-btn eu-btn--purple">
            Read the free chapters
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
      const g = grant ? (me?.premium.grant ?? null) : null;
      const kindLabel = (g && GRANT_KIND_LABEL[g.kind]) ?? "Complimentary access";
      const deferred = me && grant ? deferredSubscription(me, info.enabled) : null;
      const paymentIssue = !grant && me?.premium.subscription?.status === "past_due";
      return (
        <div className="pf-premium__state">
          <p className="pf-premium__subscribed">
            {grant
              ? g
                ? g.endsAt
                  ? `${kindLabel}: ${info.name} is yours until ${formatDate(g.endsAt)}.`
                  : `${kindLabel}: ${info.name} is yours, with nothing to pay.`
                : `You have complimentary ${info.name} access.`
              : paymentIssue
                ? "You're subscribed, but your last payment didn't go through. Update your card in Manage billing."
                : "You're subscribed. Thank you!"}
          </p>
          {deferred ? (
            <div className="pf-premium__later">
              <p className="pf-muted">
                {deferred.startsAt
                  ? `To keep reading after that, you can subscribe now. Nothing is charged until ${formatDate(deferred.startsAt)}, when this access ends.`
                  : "This access ends within two days, so subscribing now starts billing today."}
              </p>
              <PlanPicker choices={choices} chosen={chosen} onChoose={setPlan} disabled={busy !== null} />
              <button
                type="button"
                className="eu-btn eu-btn--purple"
                onClick={() => void subscribe()}
                disabled={busy !== null}
              >
                {busy === "checkout"
                  ? "Opening secure checkout…"
                  : `Subscribe${chosen.priceLabel ? ` · ${chosen.priceLabel}` : ""}${deferred.startsAt ? ` from ${formatDate(deferred.startsAt)}` : ""}`}
              </button>
            </div>
          ) : null}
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
          <PlanPicker choices={choices} chosen={chosen} onChoose={setPlan} disabled={busy !== null} />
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
