# EUPHORIA Premium: country coverage (100 most populous countries)

Prepared on 2026-11-28 for the launch decision. **Verify against Stripe's pages again before launch**: these
lists change.

Sources:
- [Managed Payments eligibility](https://docs.stripe.com/payments/managed-payments/eligibility): restricted
  customer countries.
- [Managed Payments tax compliance](https://docs.stripe.com/payments/managed-payments/tax-compliance): where Stripe
  takes on indirect-tax liability.
- [Adaptive Pricing](https://docs.stripe.com/payments/checkout/adaptive-pricing): local-currency markets.
- Population ranking: Wikipedia, "List of countries and dependencies by population".
- **Sandbox probes:** real Checkout Sessions in the Euphoria Universe sandbox with Managed Payments on, monthly
  $4.99. Each probe used a buyer email that sets the simulated location (`+location_XX`). For
  US, China and Russia the payment was also attempted.

## What the columns mean

- **Can buy**: Managed Payments sells to every country except its restricted list: China, Cuba, Iran, Kosovo,
  North Korea, Russia, Syria, Ascension Island and Tristan da Cunha. Stripe enforces it. A restricted country
  still appears in Checkout's billing-country list, but payment is refused ("China is not currently supported.",
  "Russia is not currently supported.": both seen in the sandbox).
- **Indirect tax (VAT/GST/sales tax)**:
  - **Stripe** means Managed Payments calculates, collects, files and remits the tax, and issues tax invoices.
    Domestic US sales are also covered.
  - **EUPHORIA** means Managed Payments still processes the sale, handles fraud and disputes and supports the
    reader, but **the tax obligations are EUPHORIA's**. That includes registering where a country requires it,
    collecting, filing and remitting. Stripe Tax can calculate and collect in these countries once a registration
    is recorded, with no extra Stripe Tax calculation fee on Managed Payments transactions. Invoices for these sales
    carry EUPHORIA's business details, not "Sold through Link".
- **Local currency**: Adaptive Pricing is always on with Managed Payments. Where it's supported, the reader sees
  and pays a converted price; the conversion cost is included and shown (for example "includes 4% conversion fee"
  for India). Elsewhere the reader pays in USD.
- **Tax shown**: tax isn't known until the reader enters an address. Checkout shows "Enter address to calculate",
  then the tax line and the total, before the reader pays. In the sandbox a New York address showed $0.00 tax.

## Summary

- **94 of the 100 can buy.** The 6 that can't are China, Russia, Iran, Syria, North Korea
  and Cuba.
- **Stripe handles indirect tax in 46 of those 94.** That includes
  the US, the EU, the UK, Japan, India, Indonesia, Mexico, Turkey, Vietnam, Canada, Australia and South Africa.
- **In 48 of them the indirect tax would be EUPHORIA's**:
  Pakistan (PK), Brazil (BR), Bangladesh (BD), Democratic Republic of the Congo (CD), Ethiopia (ET), Tanzania (TZ), Colombia (CO), Sudan (SD), Myanmar (MM), Algeria (DZ), Argentina (AR), Iraq (IQ), Afghanistan (AF), Uzbekistan (UZ), Angola (AO), Morocco (MA), Mozambique (MZ), Peru (PE), Ivory Coast (CI), Yemen (YE), Madagascar (MG), Venezuela (VE), Niger (NE), Burkina Faso (BF), Mali (ML), Sri Lanka (LK), Malawi (MW), Somalia (SO), Chile (CL), Chad (TD), Senegal (SN), Guatemala (GT), Ecuador (EC), Cambodia (KH), Guinea (GN), South Sudan (SS), Rwanda (RW), Benin (BJ), Burundi (BI), United Arab Emirates (AE), Tunisia (TN), Jordan (JO), Haiti (HT), Bolivia (BO), Dominican Republic (DO), Honduras (HN), Papua New Guinea (PG), Sierra Leone (SL).
- **19 of the 94 pay in USD**, because Adaptive Pricing doesn't cover them:
  Nigeria (NG), Democratic Republic of the Congo (CD), Ethiopia (ET), Egypt (EG), Sudan (SD), Myanmar (MM), Argentina (AR), Iraq (IQ), Ghana (GH), Venezuela (VE), Malawi (MW), Somalia (SO), Ecuador (EC), Zimbabwe (ZW), South Sudan (SS), Tunisia (TN), Jordan (JO), Papua New Guinea (PG), Sierra Leone (SL). The sandbox showed USD for Nigeria, Egypt, Argentina and Ethiopia, as expected.

**Decision for launch (with an accountant).** For the countries where the tax is EUPHORIA's, choose one of these:
1. Sell there and register where thresholds require it. Many of these countries tax foreign sellers of digital
   services, some from the first sale.
2. Sell there while below the thresholds, monitoring them with Stripe Tax.
3. Don't sell there yet. **Built (2026-11-29) and the default**: the `premium_countries` setting (Admin → Settings →
   "Where Premium is sold").
   - Default `{"mode": "stripe_tax"}`: Premium is sold only in the 82 countries where Managed Payments takes on the
     tax, which covers 46 of the top 100.
   - `{"mode": "list", "countries": [...]}` narrows it further, for example to where a pre-tax price display is
     allowed (next section).
   - `{"mode": "all"}` sells everywhere Stripe allows. Choose it only with an accountant's OK.
   - Stripe's restricted countries are refused whatever the setting says.

   How it is enforced:
   - **Free chapters are unaffected everywhere.**
   - Checkout is refused with `premium_unavailable_country`, before any Stripe call.
   - The Premium page asks `GET /api/premium/availability` and explains.
   - The check uses the visitor's connection country (Cloudflare), which isn't always the tax country (the billing
     address). So every paid invoice also records its **billing country**. One outside the policy is flagged in
     Admin → Overview → "Invoices to review". Nothing is refunded or cancelled automatically.
   - Unknown or Tor connections can buy only in `all` mode.

## Price display: where "US$4.99 before tax" is a problem

Research for the legal review, not legal advice (2026-11-28; sources in the research notes). Under Managed Payments
Stripe/Link is the seller of record. Consumer-protection rules, however, regulate whoever publishes the pricing page,
so that is likely EUPHORIA.

| Risk | Where | Rule (short) |
|---|---|---|
| **High** | United Kingdom | DMCC Act 2024 and CMA209: VAT must be in the headline total; a rolling monthly plan shows its total monthly price |
| **High** | EU/EEA, including Norway | UCPD art. 7(4)(c), CRD art. 6(1)(e) (total per billing period), national laws such as Germany's PAngV |
| **High** | Australia | ACL s.48: the GST-inclusive total must be at least as prominent as any part |
| Clear duty | Japan, Switzerland (CHF expected), India, Turkey, Mexico, UAE, Saudi Arabia | Tax-inclusive total required in consumer price displays |
| Probably | South Korea, Brazil (also needs a BRL conversion), New Zealand | First-screen total or clarity rules; inclusive by convention |
| **Lower** | US, Canada, Singapore (overseas OVR vendors exempt), South Africa (needs a "VAT will be added" statement), Indonesia (disclosure only) | Pre-tax headline acceptable with the right wording |
| Unclear | Philippines | Retail goods rule; unclear for digital services |

A correct tax line in Stripe Checkout probably doesn't cure a pre-tax headline on the pricing page in the
high-risk markets.

What this means for launch (owner and legal decision; nothing is built for it):
- **The safest $0 option** keeps the current pricing. Set "Only these countries" to US, CA, SG, ZA and ID (the
  preset button), and add a "VAT will be added" sentence for South Africa. Note that Singapore, South Africa and
  Indonesia sit inside the Stripe-taxed list.
- **To sell in the UK, EU, Australia or Japan**, the pricing page has to show a local, tax-inclusive price per
  country. That is a site feature (not built), and it needs matching `tax_behavior: inclusive` prices or a decision
  to absorb the tax. Both keep $4.99 / $49.99 as the US price but change what other countries see.

## The 100 countries

| # | Country | ISO | Can buy | Indirect tax | Local currency | Sandbox probe (monthly) |
|---|---|---|---|---|---|---|
| 1 | India | IN | yes | Stripe | yes | ₹482.22 (incl. 4% conversion fee) |
| 2 | China | CN | **no** (restricted) | — | — | CN¥34.54 shown; payment refused |
| 3 | United States | US | yes | Stripe | yes | $4.99; paid ✓ |
| 4 | Indonesia | ID | yes | Stripe | yes | IDR 95,049.01 |
| 5 | Pakistan | PK | yes | **EUPHORIA** | yes | PKR 1,435.37 |
| 6 | Nigeria | NG | yes | Stripe | no (USD) | USD $4.99 |
| 7 | Brazil | BR | yes | **EUPHORIA** | yes | R$28.85 |
| 8 | Bangladesh | BD | yes | **EUPHORIA** | yes | BDT 651.17 |
| 9 | Russia | RU | **no** (restricted) | — | — | USD shown; payment refused |
| 10 | Mexico | MX | yes | Stripe | yes | MX$102.00 |
| 11 | Japan | JP | yes | Stripe | yes | ¥828 |
| 12 | Democratic Republic of the Congo | CD | yes | **EUPHORIA** | no (USD) |  |
| 13 | Philippines | PH | yes | Stripe | yes | ₱330.69 |
| 14 | Ethiopia | ET | yes | **EUPHORIA** | no (USD) | USD $4.99 |
| 15 | Egypt | EG | yes | Stripe | no (USD) | USD $4.99 |
| 16 | Vietnam | VN | yes | Stripe | yes | ₫134,079 |
| 17 | Iran | IR | **no** (restricted) | — | — | USD shown |
| 18 | Turkey | TR | yes | Stripe | yes | TRY 263.42 |
| 19 | Germany | DE | yes | Stripe | yes | €4.75 |
| 20 | Thailand | TH | yes | Stripe | yes |  |
| 21 | Tanzania | TZ | yes | **EUPHORIA** | yes |  |
| 22 | United Kingdom | GB | yes | Stripe | yes | £3.96 |
| 23 | France | FR | yes | Stripe | yes |  |
| 24 | South Africa | ZA | yes | Stripe | yes | ZAR 90.11 |
| 25 | Italy | IT | yes | Stripe | yes |  |
| 26 | Kenya | KE | yes | Stripe | yes |  |
| 27 | Colombia | CO | yes | **EUPHORIA** | yes | COP 18,076.94 |
| 28 | Sudan | SD | yes | **EUPHORIA** | no (USD) |  |
| 29 | Myanmar | MM | yes | **EUPHORIA** | no (USD) |  |
| 30 | South Korea | KR | yes | Stripe | yes | ₩6,920 |
| 31 | Spain | ES | yes | Stripe | yes |  |
| 32 | Algeria | DZ | yes | **EUPHORIA** | yes |  |
| 33 | Argentina | AR | yes | **EUPHORIA** | no (USD) | USD $4.99 |
| 34 | Iraq | IQ | yes | **EUPHORIA** | no (USD) |  |
| 35 | Uganda | UG | yes | Stripe | yes |  |
| 36 | Afghanistan | AF | yes | **EUPHORIA** | yes |  |
| 37 | Canada | CA | yes | Stripe | yes |  |
| 38 | Uzbekistan | UZ | yes | **EUPHORIA** | yes |  |
| 39 | Angola | AO | yes | **EUPHORIA** | yes |  |
| 40 | Morocco | MA | yes | **EUPHORIA** | yes |  |
| 41 | Poland | PL | yes | Stripe | yes |  |
| 42 | Saudi Arabia | SA | yes | Stripe | yes |  |
| 43 | Mozambique | MZ | yes | **EUPHORIA** | yes |  |
| 44 | Malaysia | MY | yes | Stripe | yes |  |
| 45 | Ghana | GH | yes | Stripe | no (USD) |  |
| 46 | Peru | PE | yes | **EUPHORIA** | yes |  |
| 47 | Ivory Coast | CI | yes | **EUPHORIA** | yes |  |
| 48 | Yemen | YE | yes | **EUPHORIA** | yes |  |
| 49 | Madagascar | MG | yes | **EUPHORIA** | yes |  |
| 50 | Ukraine | UA | yes | Stripe | yes |  |
| 51 | Nepal | NP | yes | Stripe | yes |  |
| 52 | Cameroon | CM | yes | Stripe | yes |  |
| 53 | Venezuela | VE | yes | **EUPHORIA** | no (USD) |  |
| 54 | Australia | AU | yes | Stripe | yes | A$7.80 |
| 55 | Niger | NE | yes | **EUPHORIA** | yes |  |
| 56 | Syria | SY | **no** (restricted) | — | — |  |
| 57 | North Korea | KP | **no** (restricted) | — | — |  |
| 58 | Burkina Faso | BF | yes | **EUPHORIA** | yes |  |
| 59 | Mali | ML | yes | **EUPHORIA** | yes |  |
| 60 | Taiwan | TW | yes | Stripe | yes |  |
| 61 | Zambia | ZM | yes | Stripe | yes |  |
| 62 | Sri Lanka | LK | yes | **EUPHORIA** | yes |  |
| 63 | Malawi | MW | yes | **EUPHORIA** | no (USD) |  |
| 64 | Kazakhstan | KZ | yes | Stripe | yes |  |
| 65 | Somalia | SO | yes | **EUPHORIA** | no (USD) |  |
| 66 | Chile | CL | yes | **EUPHORIA** | yes |  |
| 67 | Chad | TD | yes | **EUPHORIA** | yes |  |
| 68 | Senegal | SN | yes | **EUPHORIA** | yes |  |
| 69 | Romania | RO | yes | Stripe | yes |  |
| 70 | Guatemala | GT | yes | **EUPHORIA** | yes |  |
| 71 | Ecuador | EC | yes | **EUPHORIA** | no (USD) |  |
| 72 | Netherlands | NL | yes | Stripe | yes |  |
| 73 | Cambodia | KH | yes | **EUPHORIA** | yes |  |
| 74 | Guinea | GN | yes | **EUPHORIA** | yes |  |
| 75 | Zimbabwe | ZW | yes | Stripe | no (USD) |  |
| 76 | South Sudan | SS | yes | **EUPHORIA** | no (USD) |  |
| 77 | Rwanda | RW | yes | **EUPHORIA** | yes |  |
| 78 | Benin | BJ | yes | **EUPHORIA** | yes |  |
| 79 | Burundi | BI | yes | **EUPHORIA** | yes |  |
| 80 | United Arab Emirates | AE | yes | **EUPHORIA** | yes |  |
| 81 | Tunisia | TN | yes | **EUPHORIA** | no (USD) |  |
| 82 | Belgium | BE | yes | Stripe | yes |  |
| 83 | Jordan | JO | yes | **EUPHORIA** | no (USD) |  |
| 84 | Haiti | HT | yes | **EUPHORIA** | yes |  |
| 85 | Portugal | PT | yes | Stripe | yes |  |
| 86 | Bolivia | BO | yes | **EUPHORIA** | yes |  |
| 87 | Czech Republic | CZ | yes | Stripe | yes |  |
| 88 | Dominican Republic | DO | yes | **EUPHORIA** | yes |  |
| 89 | Tajikistan | TJ | yes | Stripe | yes |  |
| 90 | Sweden | SE | yes | Stripe | yes |  |
| 91 | Greece | GR | yes | Stripe | yes |  |
| 92 | Israel | IL | yes | Stripe | yes |  |
| 93 | Azerbaijan | AZ | yes | Stripe | yes |  |
| 94 | Honduras | HN | yes | **EUPHORIA** | yes |  |
| 95 | Papua New Guinea | PG | yes | **EUPHORIA** | no (USD) |  |
| 96 | Hungary | HU | yes | Stripe | yes |  |
| 97 | Cuba | CU | **no** (restricted) | — | — |  |
| 98 | Sierra Leone | SL | yes | **EUPHORIA** | no (USD) |  |
| 99 | Austria | AT | yes | Stripe | yes |  |
| 100 | Switzerland | CH | yes | Stripe | yes |  |
