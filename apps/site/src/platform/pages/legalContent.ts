/**
 * DRAFT legal copy for /terms, /privacy and /subscription-terms.
 *
 * Plain-language drafts pending legal review; NOT in effect. Square-bracketed
 * text marks a decision still to be made and is highlighted on the page.
 * `{contact}` is replaced by the support address (site settings / build env)
 * or, when none is configured, by GENERIC_CONTACT. No address is hardcoded.
 */
import type { LegalDoc } from "./Legal";

export const DRAFT_BANNER = "Draft — pending legal review. Not yet in effect.";
export const CONTACT_TOKEN = "{contact}";
export const GENERIC_CONTACT = "the contact address listed on this site";

export interface LegalContext {
  premiumName: string;
  /** Admin display label (e.g. "$4.99 / month"); null when unset. */
  priceLabel: string | null;
  /** The yearly plan's label (e.g. "$49.99 / year"); set only while yearly is on sale. */
  yearlyPriceLabel?: string | null;
}

export interface LegalSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface LegalDocument {
  title: string;
  summary: string;
  sections: LegalSection[];
}

export const LEGAL_NAV: ReadonlyArray<{ doc: LegalDoc; path: string; label: string }> = [
  { doc: "terms", path: "/terms", label: "Terms of Use" },
  { doc: "privacy", path: "/privacy", label: "Privacy Policy" },
  { doc: "subscription", path: "/subscription-terms", label: "Subscription Terms" },
];

function terms(): LegalDocument {
  return {
    title: "Terms of Use",
    summary:
      "The rules for using the EUPHORIA Universe website, the manga reader and your EUPHORIA account.",
    sections: [
      {
        heading: "About these terms",
        paragraphs: [
          "These terms cover the EUPHORIA Universe website, including the manga reader, EUPHORIA accounts and the EUPHORIA Premium subscription. By creating an account or using the site, you agree to them. Paid subscriptions are also covered by the Subscription Terms, and how we handle your information is explained in the Privacy Policy.",
        ],
      },
      {
        heading: "Who can use EUPHORIA",
        paragraphs: [
          "You need to be old enough to agree to these terms where you live, and at least 13 years old, to create an account. If you're under 18, you need a parent or guardian's permission to subscribe. [age requirements to be confirmed]",
          "Some chapters are marked Mature and may not be suitable for younger readers.",
        ],
      },
      {
        heading: "Your account",
        paragraphs: [
          "One EUPHORIA account works for the manga and the TCG beta: it's the same sign-in, and these terms apply to your use of it on this site.",
        ],
        bullets: [
          "Use an email address you control. We'll ask you to verify it before you subscribe.",
          "Keep your password safe and don't share your account. You're responsible for what happens on it.",
          "Tell us at {contact} if you think someone else has used your account.",
        ],
      },
      {
        heading: "Acceptable use",
        paragraphs: ["When you use EUPHORIA, please don't:"],
        bullets: [
          "try to get around previews, paywalls, rate limits or other access controls, or access pages you haven't unlocked;",
          "scrape, crawl, bulk-download or archive the site, its chapters or its images, by hand or with automated tools;",
          "interfere with the site's security or operation, or try to access other people's accounts or data;",
          "use the site to harass anyone, or for anything unlawful.",
        ],
      },
      {
        heading: "The EUPHORIA manga and art",
        paragraphs: [
          "The EUPHORIA manga, its story, characters and artwork, and the rest of the site's content are protected by copyright and other intellectual-property laws. They belong to EUPHORIA or its licensors.",
          "Your account (and, if you subscribe, your subscription) gives you a personal, non-transferable, revocable permission to read the manga on this site for your own enjoyment. It doesn't transfer any ownership of the content to you.",
        ],
        bullets: [
          "Personal reading only: no commercial use.",
          "No redistribution: don't copy, re-upload, share or sell pages, chapters or artwork, including screenshots or downloads of premium pages. Sharing a link to the site is always fine.",
          "No scraping, automated downloading, or use of our content to train AI or machine-learning models.",
          "Fan art and discussion are welcome. [fan-content guidelines to be confirmed]",
        ],
      },
      {
        heading: "Changes",
        paragraphs: [
          "EUPHORIA is in active development, so features and content will change. If we change these terms in a material way, we'll update this page and, where appropriate, tell account holders before the change takes effect. Continuing to use the site after that means you accept the updated terms.",
        ],
      },
      {
        heading: "Suspension and termination",
        paragraphs: [
          "You can stop using EUPHORIA at any time and ask us to delete your account by contacting {contact}. Because the account is shared with the TCG beta, deleting it removes access to both.",
          "We may suspend or close an account that breaks these terms or puts the service or other people at risk. [treatment of an active subscription when an account is closed to be confirmed]",
        ],
      },
      {
        heading: "Disclaimers",
        paragraphs: [
          "The site is provided \"as is\" while it's being built. We work to keep it available and accurate, but we can't promise it will always be uninterrupted or error-free. To the extent the law allows, we aren't liable for indirect or consequential losses. Nothing in these terms limits rights you have under consumer-protection laws that can't be waived. [liability cap and governing law to be confirmed]",
        ],
      },
      {
        heading: "Contact",
        paragraphs: ["Questions about these terms? Contact {contact}."],
      },
    ],
  };
}

function privacy(): LegalDocument {
  return {
    title: "Privacy Policy",
    summary: "What EUPHORIA collects when you use the site and your account, why, and the choices you have.",
    sections: [
      {
        heading: "Your account",
        paragraphs: [
          "When you create an account we store your email address, your password (held by our authentication provider in hashed form; we never see it), an optional display name, and whether you've verified your email address. The same account is used for the TCG beta.",
        ],
      },
      {
        heading: "Reading progress and bookmarks",
        paragraphs: [
          "If you're signed in, we save the last page you reached in each chapter, whether you finished it, and any bookmarks and bookmark notes you create, so you can pick up where you left off.",
        ],
      },
      {
        heading: "Preferences",
        paragraphs: [
          "We store your reader settings (view mode and reading direction), whether you've acknowledged mature-content notices, and your email choices (new-chapter and news emails).",
        ],
      },
      {
        heading: "Analytics",
        paragraphs: [
          "We use first-party analytics to understand how the site is used: events such as opening or finishing a chapter, seeing the subscription prompt, and clicking calls to action, along with the referring site, campaign tags and an approximate country. To count unique readers without identifying you, your browser stores a random, anonymous visitor ID. If you're signed in, events are linked to your account.",
          "We also use Google Analytics, which sets its own cookies and processes data under Google's terms. [cookie-consent approach to be confirmed]",
        ],
      },
      {
        heading: "Payments",
        paragraphs: [
          "Subscriptions are processed by Stripe. You enter your card details on Stripe's checkout page: they go directly to Stripe and are never stored by us. Stripe shares with us a record of your subscription and invoices (status, plan, amounts, dates and a Stripe customer reference), which we keep to provide your access and for our accounts.",
        ],
      },
      {
        heading: "Service providers",
        paragraphs: [
          "We use these providers to run EUPHORIA. They process data on our behalf, and we don't sell your personal information.",
        ],
        bullets: [
          "Supabase: accounts, sign-in and our database.",
          "Cloudflare: hosting, security and image delivery.",
          "Stripe: payments and billing.",
          "Our email provider: verification and account emails. [provider to be confirmed]",
          "Google Analytics: site analytics.",
        ],
      },
      {
        heading: "Founder List emails",
        paragraphs: [
          "The Founder List (Kickstarter and launch updates) is a separate email list. Joining it doesn't create an account, and creating an account doesn't add you to it. Every Founder List email includes a way to unsubscribe.",
        ],
      },
      {
        heading: "How long we keep data",
        paragraphs: [
          "We keep your account information while your account exists. Reading progress, bookmarks and preferences are deleted with your account. Billing records are kept for as long as tax and accounting rules require. Analytics events are kept for a limited period. [retention periods to be confirmed]",
        ],
      },
      {
        heading: "Your rights",
        paragraphs: [
          "You can see and change most of your information on your account page. To get a copy of your data, correct it, or delete your account, contact {contact}. Depending on where you live, you may have further rights, including the right to complain to a data-protection authority.",
        ],
      },
      {
        heading: "Contact",
        paragraphs: ["Privacy questions or requests: {contact}."],
      },
    ],
  };
}

function subscription(ctx: LegalContext): LegalDocument {
  const labels = [ctx.priceLabel, ctx.yearlyPriceLabel].filter((l): l is string => typeof l === "string" && l !== "");
  const price = labels.length > 0
    ? `You pay the price shown at checkout before you confirm (currently ${labels.join(" or ")}).`
    : "You pay the price shown at checkout before you confirm.";
  const yearly = typeof ctx.yearlyPriceLabel === "string" && ctx.yearlyPriceLabel !== "";
  return {
    title: "Subscription Terms",
    summary: `How ${ctx.premiumName} billing, renewal and cancellation work.`,
    sections: [
      {
        heading: "The subscription",
        paragraphs: [
          `${ctx.premiumName} is a ${yearly ? "monthly or annual" : "monthly"} subscription that unlocks the premium chapters on the EUPHORIA site while it's active.${yearly ? " Both plans unlock exactly the same chapters; only how often you pay differs." : ""} It's part of your EUPHORIA account and is also covered by the Terms of Use.`,
        ],
      },
      {
        heading: "Price and taxes",
        paragraphs: [
          `${price} Prices are set in US dollars before tax. Depending on where you live, tax may be added, and checkout may show the price in your local currency (including any currency-conversion cost). Checkout always shows the final amount, with any tax, before you confirm.`,
        ],
      },
      {
        heading: "Automatic renewal",
        paragraphs: [
          yearly
            ? "Your subscription renews automatically at the end of each billing period (every month or every year, depending on the plan you chose), and your payment method is charged at each renewal until you cancel."
            : "Your subscription renews automatically every month, and your payment method is charged each month until you cancel.",
        ],
      },
      ...(yearly
        ? [
            {
              heading: "Switching plans",
              paragraphs: [
                "You can switch between monthly and annual billing in Manage billing. Moving to annual takes effect straight away: you're charged the annual price, less a credit for the unused part of your current month. Moving to monthly takes effect when the year you've paid for ends.",
              ],
            },
          ]
        : []),
      {
        heading: "Premium without a subscription",
        paragraphs: [
          `We may give ${ctx.premiumName} access without a paid subscription: for example complimentary access, a gift, a founding membership, or time you already paid for elsewhere (such as a paid Substack subscription) carried over to your account. This access is never charged. It lasts until the end date we tell you, or has no end date, and it isn't a subscription, so nothing renews when it ends. Access given to an email address applies once an account with that verified address exists.`,
          "If you subscribe while such access is running, your first payment is taken when that access ends, and the subscription then renews as described above; you can cancel before then without paying anything. Access given by mistake, or obtained through misuse, may be withdrawn. [confirm at launch]",
        ],
      },
      {
        heading: "Cancelling",
        paragraphs: [
          "Cancel anytime from Manage billing on your account page. Cancelling stops future renewals; you keep access until the end of the period you've already paid for.",
        ],
      },
      {
        heading: "Failed payments",
        paragraphs: [
          "If a renewal payment fails, Stripe will retry it and we'll ask you to update your card in Manage billing. Your access continues for a short grace period; if the payment still doesn't go through, premium access pauses until it does. [grace-period length to be confirmed]",
        ],
      },
      {
        heading: "Refunds",
        paragraphs: ["[refund policy to be confirmed]"],
      },
      {
        heading: "Price changes",
        paragraphs: [
          "If the price changes, we'll tell you in advance, and the new price applies from your first renewal after the notice period. You can cancel before then. [notice period to be confirmed]",
        ],
      },
      {
        heading: "Who processes your payment",
        paragraphs: [
          "Payments are processed by Stripe; your card details are never stored by us. If Stripe acts as the merchant of record for your purchase, Stripe's terms also apply to that sale. [confirm at launch]",
        ],
      },
      {
        heading: "Contact",
        paragraphs: ["Billing questions: {contact}."],
      },
    ],
  };
}

export function legalDocument(doc: LegalDoc, ctx: LegalContext): LegalDocument {
  if (doc === "privacy") return privacy();
  if (doc === "subscription") return subscription(ctx);
  return terms();
}

export type LegalSegment = { kind: "text"; text: string } | { kind: "todo"; text: string } | { kind: "contact" };

/** Splits copy into plain text, `[to-be-confirmed]` markers and the contact slot. */
export function legalSegments(text: string): LegalSegment[] {
  const out: LegalSegment[] = [];
  for (const part of text.split(/(\{contact\}|\[[^\]]+\])/)) {
    if (part === "") continue;
    if (part === CONTACT_TOKEN) out.push({ kind: "contact" });
    else if (part.startsWith("[") && part.endsWith("]")) out.push({ kind: "todo", text: part });
    else out.push({ kind: "text", text: part });
  }
  return out;
}
