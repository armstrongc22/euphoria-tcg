/**
 * Presentational panels for the reader: mature-content gate, paywall,
 * chapter end, and full-screen status screens. No data fetching here.
 *
 * Copy rule: the mission message is shown VERBATIM from site settings (or the
 * migration's default); nothing here invents funding claims or promises.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { DEFAULT_MISSION } from "../settings";
import { track, type TrackCta } from "../track";
import type { Manifest, PublicSettings } from "../types";
import { chapterLabel } from "../ui";
import { amazonUrlFor, missionText as missionFrom } from "./readerLogic";

const missionText = (settings: PublicSettings): string => missionFrom(settings, DEFAULT_MISSION);

/** Kickstarter link from settings when it is a real https URL. */
function kickstarterUrl(settings: PublicSettings): string | null {
  const u = (settings.kickstarter?.url ?? "").trim();
  return /^https:\/\//i.test(u) ? u : null;
}

function premiumName(settings: PublicSettings): string {
  const n = typeof settings.premium_name === "string" ? settings.premium_name.trim() : "";
  return n !== "" ? n : "EUPHORIA Premium";
}

const pages = (n: number): string => `${n} ${n === 1 ? "page" : "pages"}`;

/**
 * Whether the end of a chapter offers Premium. The manifest's `entitled` is
 * true on every free chapter (all of its pages are open), so it can't tell a
 * subscriber from a first-time reader; /api/me can. Signed-in readers see the
 * offer only once /api/me says they don't have Premium (no flash for members).
 */
export function offerSubscribe(
  access: Pick<Manifest["access"], "premiumEnabled" | "reason">,
  signedIn: boolean,
  hasPremium: boolean | null,
): boolean {
  if (!access.premiumEnabled) return false;
  if (access.reason === "subscriber" || access.reason === "admin_preview") return false;
  return signedIn ? hasPremium === false : true;
}

/** Subscribe destination: /premium, through sign-up first when signed out. */
export function subscribeHref(signedIn: boolean): string {
  return signedIn ? "/premium" : "/account/signup?next=/premium";
}

/** Full-screen centred message (loading, errors, not found). */
export function ReaderScreen({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rdr-screen">
      <div className="rdr-screen__card">
        {title ? <h1 className="rdr-screen__title">{title}</h1> : null}
        {children}
      </div>
    </div>
  );
}

export function MatureGate({
  warning,
  chapterHref,
  onContinue,
}: {
  warning: string | null;
  chapterHref: string;
  onContinue: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <div className="rdr-screen rdr-screen--gate">
      <section className="rdr-screen__card" aria-labelledby="rdr-gate-title">
        <p className="pf-eyebrow">Content warning</p>
        <h1 id="rdr-gate-title" className="rdr-screen__title" tabIndex={-1} ref={headingRef}>
          This chapter is for mature readers
        </h1>
        <p className="rdr-gate__warning">
          {warning?.trim() || "This chapter contains mature themes that may not be suitable for all readers."}
        </p>
        <div className="pf-actions">
          <button type="button" className="eu-btn eu-btn--red" onClick={onContinue}>
            Continue
          </button>
          <Link to={chapterHref} className="eu-btn eu-btn--plain">
            Back to chapter
          </Link>
        </div>
      </section>
    </div>
  );
}

function ExternalCta({
  href,
  cta,
  chapterId,
  className,
  children,
}: {
  href: string;
  cta: TrackCta;
  chapterId: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className={className}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track("cta_click", { cta, chapterId })}
    >
      {children}
      <span className="rdr-sr"> (opens in a new tab)</span>
    </a>
  );
}

export function Paywall({
  manifest,
  settings,
  signedIn,
  accountsEnabled,
  viewerPremium,
  loginHref,
  chapterHref,
  onReload,
}: {
  manifest: Manifest;
  settings: PublicSettings;
  signedIn: boolean;
  accountsEnabled: boolean;
  /** /api/me says premium is active although this manifest is locked (e.g. just subscribed). */
  viewerPremium: boolean;
  loginHref: string;
  chapterHref: string;
  onReload: () => void;
}) {
  const { chapter, access } = manifest;
  const shown = access.previewPages;
  const locked = access.lockedPages;
  const benefits = Array.isArray(settings.premium_benefits)
    ? settings.premium_benefits.filter((b): b is string => typeof b === "string" && b.trim() !== "")
    : [];
  const price = typeof settings.premium_price_label === "string" ? settings.premium_price_label.trim() : "";
  return (
    <section className="rdr-panel rdr-paywall" aria-labelledby="rdr-paywall-title" data-no-tap="">
      <p className="pf-eyebrow">{shown > 0 ? "Free preview complete" : "Premium chapter"}</p>
      {access.premiumEnabled ? (
        <>
          <h2 id="rdr-paywall-title" className="rdr-panel__title">
            Keep reading with {premiumName(settings)}
          </h2>
          <p className="pf-muted">
            {shown > 0
              ? `You've read the ${shown}-page free preview of ${chapterLabel(chapter.number)}. The remaining ${pages(locked)} ${locked === 1 ? "is" : "are"} for members.`
              : `${chapterLabel(chapter.number)} is for members.`}
          </p>
          {price ? <p className="rdr-paywall__price">{price}</p> : null}
          {benefits.length > 0 ? (
            <ul className="rdr-paywall__benefits">
              {benefits.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
          {viewerPremium ? (
            <div className="pf-actions">
              <button type="button" className="eu-btn eu-btn--purple" onClick={onReload}>
                Your membership is active — reload chapter
              </button>
            </div>
          ) : (
            <div className="pf-actions">
              <Link
                to={subscribeHref(signedIn)}
                className="eu-btn eu-btn--purple"
                onClick={() => track("cta_click", { cta: "subscribe", chapterId: chapter.id })}
              >
                Subscribe
              </Link>
              {!signedIn && accountsEnabled ? (
                <Link to={loginHref} className="eu-btn eu-btn--plain eu-btn--sm">
                  Already a member? Sign in
                </Link>
              ) : null}
            </div>
          )}
        </>
      ) : (
        <>
          <h2 id="rdr-paywall-title" className="rdr-panel__title">
            Subscriptions open soon
          </h2>
          <p className="pf-muted">
            {shown > 0
              ? `That's the end of the free preview of ${chapterLabel(chapter.number)}. The full chapter will be available to members once subscriptions open.`
              : `${chapterLabel(chapter.number)} will be available to members once subscriptions open.`}
          </p>
          <div className="pf-actions">
            <Link
              to="/manga#kickstarter"
              className="eu-btn eu-btn--purple"
              onClick={() => track("cta_click", { cta: "founder_list", chapterId: chapter.id })}
            >
              Join the Founder List
            </Link>
          </div>
        </>
      )}
      <p className="pf-mission">{missionText(settings)}</p>
      <p className="rdr-panel__links">
        <Link to={chapterHref}>Back to chapter</Link>
        <Link to="/manga/chapters">All chapters</Link>
      </p>
    </section>
  );
}

export function ChapterEnd({
  manifest,
  settings,
  signedIn,
  hasPremium = null,
}: {
  manifest: Manifest;
  settings: PublicSettings;
  signedIn: boolean;
  /** useAuth().me?.premium.active; null while unknown. */
  hasPremium?: boolean | null;
}) {
  const { chapter, access, next } = manifest;
  const amazon = amazonUrlFor(chapter.amazonUrl, settings);
  const kickstarter = kickstarterUrl(settings);
  const id = chapter.id;
  return (
    <section className="rdr-panel rdr-end" aria-labelledby="rdr-end-title" data-no-tap="">
      <p className="pf-eyebrow">End of {chapterLabel(chapter.number)}</p>
      <h2 id="rdr-end-title" className="rdr-panel__title">
        {next ? "On to the next chapter" : "You're all caught up"}
      </h2>
      {next ? (
        <p className="rdr-end__next">
          <span className="rdr-end__next-label">Next · {chapterLabel(next.number)}</span>
          <span className="rdr-end__next-title">{next.title}</span>
        </p>
      ) : (
        <p className="pf-muted">The next chapter will be waiting here when it releases.</p>
      )}
      <div className="pf-actions">
        {next ? (
          <Link
            to={`/manga/read/${next.slug}`}
            className="eu-btn eu-btn--red"
            aria-label={`Read the next chapter: ${chapterLabel(next.number)}, ${next.title}`}
          >
            Read {chapterLabel(next.number)}
          </Link>
        ) : null}
        <Link to="/manga/chapters" className="eu-btn eu-btn--plain">
          Back to all chapters
        </Link>
      </div>

      <h3 className="rdr-end__support-title">Support EUPHORIA</h3>
      <div className="rdr-end__support">
        {offerSubscribe(access, signedIn, hasPremium) ? (
          <Link
            to={subscribeHref(signedIn)}
            className="eu-btn eu-btn--purple eu-btn--sm"
            onClick={() => track("cta_click", { cta: "subscribe", chapterId: id })}
          >
            Subscribe
          </Link>
        ) : null}
        {amazon ? (
          <ExternalCta href={amazon} cta="amazon" chapterId={id} className="eu-btn eu-btn--plain eu-btn--sm">
            Buy on Amazon
          </ExternalCta>
        ) : null}
        {kickstarter ? (
          <ExternalCta href={kickstarter} cta="kickstarter" chapterId={id} className="eu-btn eu-btn--plain eu-btn--sm">
            Visit our Kickstarter
          </ExternalCta>
        ) : (
          <Link
            to="/manga#kickstarter"
            className="eu-btn eu-btn--plain eu-btn--sm"
            onClick={() => track("cta_click", { cta: "founder_list", chapterId: id })}
          >
            Join the Founder List
          </Link>
        )}
        <Link
          to="/shop"
          className="eu-btn eu-btn--plain eu-btn--sm"
          onClick={() => track("cta_click", { cta: "shop", chapterId: id })}
        >
          Shop
        </Link>
      </div>
      <p className="pf-mission">{missionText(settings)}</p>
    </section>
  );
}
