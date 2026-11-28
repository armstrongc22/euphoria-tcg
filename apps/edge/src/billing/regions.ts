/**
 * Where Premium is sold (site setting `premium_countries`). Free chapters are
 * never affected: this gates only starting a paid checkout.
 *
 *   {"mode": "stripe_tax"}                   the default: countries where Managed
 *                                            Payments takes on the indirect tax
 *   {"mode": "list", "countries": ["US"]}    exactly these (ISO 3166-1 alpha-2)
 *   {"mode": "all"}                          anywhere Stripe sells
 *
 * A missing or unreadable setting means "stripe_tax": the safe choice, since
 * selling elsewhere can create tax registrations EUPHORIA doesn't hold.
 *
 * The country is Cloudflare's IP country (request.cf.country). That is not the
 * tax country, which is the billing address; so each paid invoice's billing
 * country is checked again in BillingSync and flagged for a human to review.
 * Nothing is refunded or cancelled automatically.
 */

/**
 * Countries where Managed Payments handles indirect tax on cross-border sales of
 * digital products, plus the US (domestic). Source:
 * https://docs.stripe.com/payments/managed-payments/tax-compliance (read
 * 2026-11-28). Re-check before launch and whenever Stripe announces changes.
 */
export const STRIPE_TAX_COUNTRIES: ReadonlySet<string> = new Set(
  ("AL AM AT AU AZ BB BE BG BM BN BY CA CH CM CY CZ DE DK EE EG ES FI FR GB GE GH GI GR HK HR HU ID IE IL IN " +
    "IS IT JP KE KG KR KW KY KZ LA LI LT LU LV MD MO MT MX MY NG NL NO NP NZ PH PL PT QA RO RS SA SE SG SI SK TH " +
    "TJ TR TW UA UG US VG VN ZA ZM ZW").split(" "),
);

/**
 * Managed Payments' restricted customer countries: Stripe refuses payment from
 * these whatever the setting says. Source:
 * https://docs.stripe.com/payments/managed-payments/eligibility (2026-11-28).
 */
export const STRIPE_RESTRICTED_COUNTRIES: ReadonlySet<string> = new Set(["CN", "CU", "IR", "XK", "KP", "RU", "SY", "AC", "TA"]);

export type CountryPolicy =
  | { mode: "stripe_tax" }
  | { mode: "list"; countries: string[] }
  | { mode: "all" };

export const DEFAULT_COUNTRY_POLICY: CountryPolicy = { mode: "stripe_tax" };

const CODE = /^[A-Z]{2}$/;

export function parseCountryPolicy(value: unknown): CountryPolicy {
  if (!value || typeof value !== "object") return DEFAULT_COUNTRY_POLICY;
  const v = value as { mode?: unknown; countries?: unknown };
  if (v.mode === "all") return { mode: "all" };
  if (v.mode === "list" && Array.isArray(v.countries)) {
    const countries = [...new Set(v.countries.filter((c): c is string => typeof c === "string").map((c) => c.trim().toUpperCase()))]
      .filter((c) => CODE.test(c))
      .sort();
    return { mode: "list", countries };
  }
  return DEFAULT_COUNTRY_POLICY;
}

export type Unavailable = "restricted" | "not_offered" | "unknown_country";

export interface CountryStatus {
  country: string | null;
  available: boolean;
  reason: Unavailable | null;
}

/** Cloudflare uses XX for "unknown" and T1 for Tor exit nodes. */
export function knownCountry(country: string | null | undefined): string | null {
  const c = (country ?? "").toUpperCase();
  return CODE.test(c) && c !== "XX" && c !== "T1" ? c : null;
}

export function countryAllowed(policy: CountryPolicy, country: string): boolean {
  if (STRIPE_RESTRICTED_COUNTRIES.has(country)) return false;
  if (policy.mode === "all") return true;
  if (policy.mode === "list") return policy.countries.includes(country);
  return STRIPE_TAX_COUNTRIES.has(country);
}

export function paidCountryStatus(policy: CountryPolicy, rawCountry: string | null | undefined): CountryStatus {
  const country = knownCountry(rawCountry);
  if (!country) {
    return policy.mode === "all"
      ? { country: null, available: true, reason: null }
      : { country: null, available: false, reason: "unknown_country" };
  }
  if (STRIPE_RESTRICTED_COUNTRIES.has(country)) return { country, available: false, reason: "restricted" };
  return countryAllowed(policy, country)
    ? { country, available: true, reason: null }
    : { country, available: false, reason: "not_offered" };
}

export const UNAVAILABLE_MESSAGE: Record<Unavailable, string> = {
  restricted: "Premium can't be sold in your country. Free chapters are open to everyone.",
  not_offered: "Premium isn't available in your country yet. Free chapters are open to everyone.",
  unknown_country:
    "We couldn't tell which country you're in (a VPN or Tor can hide it), so Premium can't be offered right now. Free chapters are open to everyone.",
};
