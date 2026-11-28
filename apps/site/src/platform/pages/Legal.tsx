/**
 * /terms, /privacy, /subscription-terms — DRAFT legal pages (copy in
 * legalContent.ts). Clearly bannered as not yet in effect. The contact is the
 * configured support address, or generic wording when none is set.
 */
import { Fragment } from "react";
import { Link } from "react-router-dom";
import { usePageTitle } from "../../usePageTitle";
import { usePublicSettings, useSupportEmail } from "../settings";
import { premiumInfo } from "./hubLogic";
import { DRAFT_BANNER, GENERIC_CONTACT, LEGAL_NAV, legalDocument, legalSegments } from "./legalContent";
import "./pages.css";

export type LegalDoc = "terms" | "privacy" | "subscription";

export function Legal({ doc }: { doc: LegalDoc }) {
  const { settings } = usePublicSettings();
  const support = useSupportEmail();
  const info = premiumInfo(settings);
  const content = legalDocument(doc, {
    premiumName: info.name,
    priceLabel: info.priceLabel,
    yearlyPriceLabel: info.yearlyPriceLabel,
  });
  usePageTitle(content.title);

  const render = (text: string) =>
    legalSegments(text).map((seg, i) => {
      if (seg.kind === "contact") {
        return support ? (
          <a key={i} href={`mailto:${support}`} className="pf-legal__contact">
            {support}
          </a>
        ) : (
          <Fragment key={i}>{GENERIC_CONTACT}</Fragment>
        );
      }
      if (seg.kind === "todo") {
        return (
          <mark key={i} className="pf-legal__todo">
            {seg.text}
          </mark>
        );
      }
      return <Fragment key={i}>{seg.text}</Fragment>;
    });

  return (
    <div className="pf-page pf-legal">
      <div className="pf-medium">
        <p className="pf-legal__banner" role="note">
          {DRAFT_BANNER}
        </p>
        <nav className="pf-legal__nav" aria-label="Legal documents">
          {LEGAL_NAV.map((n) => (
            <Link key={n.doc} to={n.path} aria-current={n.doc === doc ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <h1 className="pf-title">{content.title}</h1>
        <p className="pf-lede">{content.summary}</p>
        {content.sections.map((s) => (
          <section key={s.heading} className="pf-legal__section">
            <h2>{s.heading}</h2>
            {s.paragraphs.map((p, i) => (
              <p key={i}>{render(p)}</p>
            ))}
            {s.bullets ? (
              <ul>
                {s.bullets.map((b, i) => (
                  <li key={i}>{render(b)}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  );
}
