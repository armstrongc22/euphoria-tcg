import { useId } from "react";
import { Link } from "react-router-dom";
import { BETA_URL } from "../beta";
import { InterestForm } from "../signup/InterestForm";
import type { BlogCta as Cta, BlogTone } from "./posts";

interface BlogCtaProps {
  readonly cta: Cta;
  readonly tone: BlogTone;
}

/**
 * End-of-article CTA for normal blog posts: a slab of dark stone after the
 * record closes. `to: "beta"` renders as a real <a href> to the bundled beta
 * (it's a separate static app, not a router route); everything else is an
 * internal <Link>. The restricted Shaman page does NOT use this: it renders
 * its own muted archive links. Styles: pages/blog.css.
 */
export function BlogCta({ cta, tone }: BlogCtaProps) {
  const headingId = useId();
  return (
    <aside className={`bl-cta bl-tone--${tone}`} aria-labelledby={headingId}>
      <div className="bl-cta__text">
        <h2 className="bw-heading bl-cta__headline" id={headingId}>
          {cta.headline}
        </h2>
        {cta.body !== undefined && <p className="bl-cta__body">{cta.body}</p>}
      </div>
      <div className="bl-cta__links">
        {cta.links.map((link) => {
          const cls = `eu-btn ${link.primary === true ? "eu-btn--green" : "eu-btn--ghost"}`;
          return link.to === "beta" ? (
            <a key={link.label} href={BETA_URL} className={cls}>
              {link.label}
            </a>
          ) : (
            <Link key={link.label} to={link.to} className={cls}>
              {link.label}
            </Link>
          );
        })}
      </div>
    </aside>
  );
}

/**
 * The Dispatch: the blog's quiet email signup, on the index and at the end of
 * every article (never on the restricted Shaman file, which stays in-universe).
 * The form itself is the shared InterestForm, unchanged.
 */
export function BlogDispatch() {
  const headingId = useId();
  return (
    <section className="bl-dispatch" id="dispatch" aria-labelledby={headingId}>
      <div className="bl-dispatch__text">
        <h2 className="bw-subheading bl-dispatch__title" id={headingId}>
          The Dispatch
        </h2>
        <p className="bl-dispatch__line">News from the manga, the game and the world, a few times a month.</p>
      </div>
      <div className="bl-dispatch__form">
        <InterestForm source="blog" submitLabel="Join the Dispatch" />
      </div>
    </section>
  );
}
