# EUPHORIA Premium: payment methods under Managed Payments

Prepared on 2026-11-29 from Stripe's public docs (read 2026-11-28) and sandbox probes. **Check again before
launch**: Stripe changes these pages often, and several of them contradict each other (marked *conflict*).

Setup this applies to:
- a US business;
- hosted Checkout in subscription mode, with `managed_payments[enabled]=true`;
- USD prices of $4.99 a month and $49.99 a year (`tax_behavior` exclusive);
- Adaptive Pricing, which is always on under Managed Payments.

## How the methods are chosen (nothing to build)

EUPHORIA already uses **dynamic payment methods**. The Worker sends no `payment_method_types` and no
`payment_method_configuration` (Managed Payments forbids both; this is unit-tested). Stripe picks the methods for each
session from:
- the account's configuration;
- the customer's country and the presentment currency;
- the amount including tax;
- the device (Apple Pay, Google Pay);
- whether a method can be reused for renewals. Subscription mode drops one-time-only methods.

What EUPHORIA can and cannot change:

| Lever | Who | Effect |
|---|---|---|
| Configuration "Local payment methods" (default), "All local payment methods", "No local payment methods" | **Stripe Support only** ("cannot be configured directly from the Stripe Dashboard") | Which local methods are eligible at all |
| Cards, Apple Pay, Google Pay, Link | Always on; "cannot be disabled" | — |
| Klarna, Afterpay | Opt-in through Support | One-time payments only, so **useless for subscriptions** |
| Price currencies (`currency_options`) | EUPHORIA, on the Stripe price | Needed for UPI (INR) and Pix (BRL); overrides Adaptive Pricing for that currency |
| Subscription vs one-time | EUPHORIA | Premium is a subscription |

So "broadest coverage" needs **no new integration**. It needs one Support conversation and at most one pricing
decision (INR/BRL, below).

## Compatibility matrix

### 1. Fully supported for recurring Premium today (no action)

| Method | Where | Notes |
|---|---|---|
| Cards (Visa, Mastercard, Amex, Discover, JCB, UnionPay where accepted) | Worldwide | **India**: RBI e-mandate rules apply (pre-debit notice 24 h before each renewal, extra authentication above INR 15,000). Some Indian issuers refuse a USD mandate (`currency_not_supported`). |
| Apple Pay | Worldwide on supported devices | "Apple Pay recurring support for Indian customers is coming soon." |
| Google Pay | Worldwide **except India** | Needs a real card in the wallet to appear, in the sandbox too. |
| Link | Worldwide **except India** | Link is also the seller of record shown to buyers where Stripe covers tax. |
| Cash App Pay | **US customers, USD only** | On by default. Cash App's own page lists MCC 5968 (subscriptions) as prohibited; whether that applies under Managed Payments is open question 7. |

### 2. Supported, with country or currency restrictions

| Method | Restriction | What it would take |
|---|---|---|
| **UPI** (India, via UPI AutoPay) | Prices must be **in INR**: Adaptive Pricing's conversion doesn't count. Renewals are at most INR 15,000, with a 24 h pre-debit notice, and are asynchronous. *Conflict*: the UPI page says "✗ Managed Payments" while the Managed Payments pages list UPI as on by default. | Add an INR amount to both prices (`currency_options[inr]`, with `tax_behavior`). **Owner decision**, see below. |
| **Pix** (Brazil, via Pix Automático) | Prices must be **in BRL**. A US$3,000/day and US$10,000/month cap per customer for cross-border, 3.5 % IOF for the buyer, a 3-day pre-debit notice, mandate cap 400 BRL by default. Note: Brazil isn't in the Stripe-taxed list, so the default `premium_countries` doesn't sell there. | `currency_options[brl]`, and Brazil added to `premium_countries` with an accountant's OK. |
| Korean cards, Kakao Pay, Naver Pay | South Korea; prices in KRW. *Conflict*: the Managed Payments table says Adaptive Pricing covers them, but the Adaptive Pricing page limits cross-border subscriptions to cards, Link, Apple Pay and Google Pay. | Probe in live mode (`+location_KR`). KRW `currency_options` if needed. |

### 3. Needs activation or approval

| Method | Status |
|---|---|
| ACH Direct Debit | Private preview under Managed Payments. Access route unknown (open question 9). |
| Klarna, Afterpay / Clearpay | Support opt-in, but **one-time only**, so not usable for Premium. |
| Managed Payments itself | Pending Stripe's review (launch checklist §8.1). |

### 4. Incompatible with Managed Payments (or with a US business)

PayPal (Stripe offers it only to European businesses), Amazon Pay, Revolut Pay, Affirm, SEPA Direct Debit,
iDEAL / Wero, BLIK, Przelewy24, EPS, TWINT, MobilePay, Bacs, BECS, Boleto, OXXO, Konbini, Alipay, WeChat Pay,
GrabPay, PayNow, PromptPay, Pay by Bank, Zip, Satispay, MB WAY, Bizum, Swish, PayPay, Multibanco.

Also never for subscriptions: Samsung Pay and PAYCO (Korea), and Bancontact (Belgium). They are on by default, but
one-time only.

**Do not add a second payment provider** (for example PayPal directly) for these. It would break the
single-merchant-of-record model, the tax coverage and the entitlement mirror, and would be a redundant integration.

### 5. Needs verification in live mode

- UPI and Pix rendering at all (the sandbox shows neither for USD prices, which is expected; whether the Managed
  Payments sandbox renders them with INR/BRL prices is open question 5).
- Cash App Pay's subscription eligibility (question 7).
- Korean local methods on a USD price (question 3).
- Apple Pay and Google Pay: they need a real card in a real wallet, even in the sandbox.
- Which of the three configurations the live account is on (question 4).

## Sandbox evidence (2026-11-28, real Checkout Sessions, Managed Payments on, $4.99 monthly)

These were real Stripe-hosted Checkout pages opened in headless Chrome. The buyer email
(`+location_XX`) set the simulated country.

| Simulated buyer | Methods shown | Price shown |
|---|---|---|
| US | Card, Cash App Pay, Link | $4.99 + tax |
| India | Card only | ₹482.22 |
| Brazil | Card only | R$28.85 |
| 21 other countries | Card (plus Link where available) | Local currency in 17, USD in Nigeria, Egypt, Argentina and Ethiopia |
| China, Russia | Shown, but payment refused ("… is not currently supported.") | — |

Payments made: US test card paid; declined card refused; China and Russia refused at payment. Details are in
[`premium-country-coverage.md`](premium-country-coverage.md).

2026-11-29, following Stripe's test note (email, phone and `4242 4242 4242 4242`), with the Worker's exact request:
- **Phone field:** Checkout shows it only while "save my information" (Link) is ticked.
- **Monthly:** paid $4.99, and the card was saved as a Link wallet payment method.
- **Annual, billing deferred 30 days:** $0.00 today, the subscription in its trial, then $49.99 a year.
- **Managed Payments really applied** (not just the flag echoed back): each paid invoice has `issuer: stripe` and
  tax liability `stripe` under the account name "Managed Payments". Stripe is the seller of record and owes the tax.
- **Tax is calculated:**
  - New York billing address: $0.00, `product_exempt` (New York doesn't tax this digital product).
  - Seattle, WA: $4.99 + **$0.53** sales tax = $5.52, `standard_rated`.
- **API status:** the Stripe account object has no Managed Payments field. These invoice fields are the way to
  confirm it through the API.
- All test subscriptions were cancelled afterwards.

## Live activation: confirming it without a payment or a key

**The sandbox proves nothing about live.** The sandbox is a separate Stripe account
("Euphoria Universe sandbox"). The evidence above shows that **the integration** is right. It doesn't show that the
**live account** is activated and eligible. Stripe's docs (read 2026-11-29) describe no status field in the API and
don't name the statuses of the settings page. They only say that access follows "an eligibility review that
considers factors such as business type and geography". So live activation is confirmed in three layers. The first
two create nothing, and none needs a key in a file or a chat.

**1. Dashboard checks.** Live mode (sandbox switched off), read-only, about 10 minutes:
1. **Settings → Managed Payments** (`dashboard.stripe.com/settings/managed-payments`): note the exact wording the
   page shows (active, in review, action required, or anything else) and the date. Send Claude that wording; no
   screenshot of account details is needed.
2. **Home page:** no "action required" or "activate payments" banner. Account details and payouts must be complete
   before live charges work.
3. **Settings → Business:**
   - the business address is in the US (a supported location);
   - a **support email** is set (Stripe uses it for escalations, and may refund on its own if a product question
     goes unanswered for 48 hours);
   - the account is a direct account, **not** a Connect platform or a platform-controlled account. Managed Payments
     supports direct integrations only.
4. **Product catalogue → EUPHORIA Premium** (live, once created, §7.1): the tax code must be one labelled **"Eligible
   for Managed Payments"** in the tax code dropdown. That label is the only per-item eligibility indicator Stripe
   documents. The prices are $4.99 a month and $49.99 a year, with tax behaviour **exclusive**.
5. **Payment methods:** under Managed Payments they're set by Stripe. Changes go through Stripe Support, and Klarna
   and Afterpay are off by default.

**2. Written confirmation from Stripe.** Dashboard → Help → Contact support: *"Please confirm that Managed Payments is
active for live charges on this account, for a browser-only digital manga subscription (tax code ____), and that no
review or action is pending."* Add the questions in "Questions for Stripe Support" below. Keep the reply: it is the
evidence the docs can't provide.

**3. Optional, the strongest proof with no money involved.** This needs the live product and prices (§7.1). In live
mode, open **Workbench → Shell**. It runs in your own Dashboard session, so no key is copied anywhere. Create one
Checkout Session, don't open its link, and expire it at once:

```
stripe post /v1/checkout/sessions --stripe-version 2026-11-18.endive -d mode=subscription -d "line_items[0][price]=<live monthly price id>" -d "line_items[0][quantity]=1" -d "managed_payments[enabled]=true" -d success_url=https://euphoriauniverse.com/ -d cancel_url=https://euphoriauniverse.com/
stripe post /v1/checkout/sessions/<the cs_live_… id it returned>/expire
```

- A returned `cs_live_…` session means Stripe accepts Managed Payments sessions on the live account.
- An error that mentions Managed Payments means it is not active yet. Copy the message.
- This creates an unpaid session object: no charge, no customer, no invoice. Expiring it closes it.
- Skip this step if you'd rather create no live objects at all; 1 and 2 are enough until launch.
- If Workbench rejects `--stripe-version`, use **Workbench → API Explorer** with the same fields. The API version
  matters, because `managed_payments` needs 2025-03-31.basil or later.

**4. At launch:** the first real invoice must show `issuer: stripe` and tax liability "Managed Payments", the same
fields as the sandbox check (`JANUARY_LAUNCH_CHECKLIST.md` §8).

The integration already follows Stripe's live rules. Its Managed Payments sessions send none of the parameters
Stripe says to remove (`apps/edge/test/billing.test.ts` checks the full list), and it pins an API version recent
enough for `managed_payments` and `integration_identifier`.

## Owner decision: INR and BRL prices (not done)

Adding `currency_options[inr]` and `currency_options[brl]` to both prices is the only way to offer UPI and Pix. It
is a Stripe Dashboard or CLI change and needs **no code**. Trade-offs:
- You set the INR and BRL amounts yourself, and the exchange-rate risk becomes yours for those two currencies.
- Brazil is outside Stripe's tax coverage, so selling there makes Brazilian tax EUPHORIA's (accountant).
- Stripe hasn't confirmed it works under Managed Payments (question 1). Test it in the sandbox first.

Recommendation: launch with cards, wallets, Link and Cash App Pay. Ask Stripe questions 1, 2 and 5. Add INR only
if Indian readers turn up in Admin → Overview → Readers by country and checkouts fail.

## Questions for Stripe Support (send from the Dashboard once the account is under review)

1. Do INR and BRL `currency_options` on a Managed Payments subscription price localise Checkout and make UPI and Pix
   appear? Is a per-currency `tax_behavior` required (our prices are `exclusive`)?
2. The UPI page lists "✗ Managed Payments", while the Managed Payments pages list UPI as on by default. Which is
   current?
3. Do Korean cards, Kakao Pay and Naver Pay appear on a USD subscription through Adaptive Pricing? The Managed
   Payments table says yes, but the Adaptive Pricing cross-border subscription limit says no.
4. Do "Managed Payments Configuration 1/2/3" correspond to the default, all-local and no-local options? Which one is
   our live account on? We'd like "All local payment methods".
5. Does the Managed Payments sandbox render UPI and Pix at all?
6. Under Managed Payments, who sets the Pix Automático schedule (e.g. yearly for $49.99) and the mandate amount?
   Does the yearly BRL total, with tax and IOF, stay under the default 400 BRL cap?
7. Do Cash App Pay's MCC prohibitions (5968, subscriptions) apply to a Managed Payments merchant with Link as
   merchant of record?
8. What can Indian subscribers use on a USD price, given that Link and Google Pay are unavailable there and Apple
   Pay recurring is "coming soon"? How often do Indian issuers reject USD e-mandates, and would INR presentment
   avoid it?
9. How do we join the ACH Direct Debit private preview under Managed Payments? Is Instant Bank Payments through Link
   offered?
10. The how-it-works page gives Konbini and WeChat Pay as examples of local methods, but both are marked ✗ Managed
    Payments. Is that example text generic?

## Sources

- How it works: https://docs.stripe.com/payments/managed-payments/how-it-works
- Payment method configurations: https://support.stripe.com/questions/payment-method-configurations-for-managed-payments
- Update Checkout: https://docs.stripe.com/payments/managed-payments/update-checkout
- Set up: https://docs.stripe.com/payments/managed-payments/set-up
- Eligibility: https://docs.stripe.com/payments/managed-payments/eligibility
- Adaptive Pricing: https://docs.stripe.com/payments/currencies/localize-prices/adaptive-pricing
- Manual currency prices: https://docs.stripe.com/payments/checkout/localize-prices/manual-currency-prices
- Dynamic payment methods: https://docs.stripe.com/payments/payment-methods/dynamic-payment-methods
- UPI: https://docs.stripe.com/payments/upi, https://docs.stripe.com/payments/upi/upi-autopay
- India recurring: https://docs.stripe.com/india-recurring-payments
- Pix: https://docs.stripe.com/payments/pix, https://docs.stripe.com/payments/pix/pix-automatico
- Cash App Pay: https://docs.stripe.com/payments/cash-app-pay
- Link: https://docs.stripe.com/payments/link; Apple Pay: https://docs.stripe.com/apple-pay; Google Pay:
  https://docs.stripe.com/google-pay
- Per-method pages: `https://docs.stripe.com/payments/<method>` (each "Products" list shows ✗ Managed Payments for
  the methods in category 4).
