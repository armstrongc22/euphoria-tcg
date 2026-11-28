# Moving paid Substack subscribers to EUPHORIA Premium

Runbook prepared on 2026-11-29. The import side is built and tested. Everything that happens on Substack is
manual, outside this codebase, and needs the subscribers' informed consent.

**The rule that prevents double charging:** each subscriber keeps exactly the paid time they already bought, as a
dated grant on EUPHORIA. They are charged again only by whichever service they choose to renew with, and only after
that time ends.

## What the system guarantees (tested)

| Concern | How it's handled | Evidence |
|---|---|---|
| CSV import | Admin → Subscribers → Import a list, kind **Substack subscriber**. Needs an email column and an end-date column (`ends_at`; also accepted: "expiry", "expires at", "paid until", "current period end" and similar). Up to 5,000 rows per import. | `admin-grants.test.tsx`, RLS suite |
| Monthly vs annual | No plan column is needed: each row carries its own end date (about a month away for monthly payers, up to a year for annual ones). A bare date `2027-03-14` means the end of that day, UTC. | `adminLogic` parser tests |
| Bad or missing dates | Rejected with the line number, never guessed. Past dates are rejected. | parser tests |
| Duplicate import | Re-importing the same list updates end dates and creates nothing new (unique per kind and reference, which defaults to the email). Duplicate rows inside one file are reported. | RLS suite (idempotent import) |
| Email ownership | A grant for an address unlocks nothing until an account **verifies that exact address**. The verification link works only for the account that asked for it (2026-11-29 fix), so registering someone else's address can't capture their grant. | RLS suite, `account-admin.test.ts`, `account-verify.test.tsx` |
| Complimentary access | Kind **Complimentary**, with or without an end date (Substack "comp" readers). | RLS suite |
| Founding members | Kind **Founding member** (Substack's founding tier or Kickstarter backers), usually without an end date. | RLS suite |
| Revoked or refunded | Leave refunded Substack subscribers out of the file. If a grant is withdrawn later (Admin → Subscribers → Withdraw), **a re-import never restores it**: the row is reported as "revoked earlier; not restored". | RLS suite |
| Deferred billing | A migrated reader can subscribe on EUPHORIA at any time. Stripe takes the first payment only when their Substack time ends (`trial_end`). Checkout shows the remaining time as free. Within 48 hours of the end, billing starts at once (Stripe's minimum). | Worker tests; sandbox accepted `trial_end` under Managed Payments |
| No double charge on EUPHORIA | An open-ended grant (founding, comp) makes checkout refuse (`already_premium`). An existing subscription makes checkout refuse (`already_subscribed`). | Worker tests |

**Not covered by the system:** Substack's own billing. Stopping Substack renewals is step 4 below, and it is the
step that actually prevents a double charge.

## Before you start (decisions)

1. **The date of the switch.** Pick a day after EUPHORIA Premium is live in production (launch checklist §11,
   Phase B).
2. **What existing subscribers get.** The default is "your remaining paid time, free, on EUPHORIA". Annual
   subscribers keep up to a year. Founding members are usually open-ended.
3. **Which Stripe account.** Substack's paid subscriptions run on the Stripe account you connected to Substack.
   - If that is the same account you'll use for EUPHORIA, ask Stripe whether that Connect link affects **Managed
     Payments eligibility** (Managed Payments excludes platform-controlled accounts). Ask before requesting review.
   - A separate Stripe account for EUPHORIA avoids the question.

## Steps

1. **Export.**
   - Substack: Dashboard → Subscribers → export, which gives a CSV of subscribers with their emails.
   - Substack's export may not include each person's paid-through date. The reliable source is the Stripe account
     connected to Substack: Dashboard → Subscriptions → export, with the customer email and **current period end**
     per subscription.
   - Check both screens; they may have changed.
2. **Prepare one CSV per kind.** The columns are `email,ends_at`. Optionally add `reference` (for example the Stripe
   subscription id, which makes re-imports exact).
   - **Substack subscriber:** everyone with a paid, active subscription. `ends_at` is their current period end.
   - **Founding member:** founding-tier readers, usually without `ends_at`.
   - **Complimentary:** Substack comps you want to keep.
   - Leave out anyone refunded, in a dispute, or already cancelled with no time left.
3. **Import** in Admin → Subscribers → Import a list (in production, live mode).
   - Read the summary: created, updated, **linked** (the address was already verified on EUPHORIA, so the grant
     attached at once), and any problems by line.
   - Fix the problem lines and import again. Re-importing is safe.
4. **Stop Substack renewals** for everyone you imported, so nobody is charged on Substack at their next renewal. Do
   it on Substack, or on the connected Stripe account if Substack's help center says that's the supported way.
   - Confirm the exact method in Substack's help center first; I couldn't verify it.
   - Do it **after** step 3 succeeds and **before** the earliest `ends_at`.
5. **Tell subscribers** (template below). Ask them to sign up on EUPHORIA **with the same email**, then press the
   link in the verification email while signed in.
6. **Watch** Admin → Subscribers → "Waiting for sign-up" (unclaimed grants) and Admin → Overview → Channels
   (Substack). Send one reminder before the first renewals come due.
7. **After the paid time ends**, each reader either subscribes on EUPHORIA (they may already have, with billing
   deferred to this date) or reads the free chapters. Nobody is charged without having subscribed themselves on
   EUPHORIA.

## Consent and communication

Readers agreed to Substack's terms, not EUPHORIA's. So the move is opt-in:
- Nobody is signed up or charged on EUPHORIA without acting themselves. Grants are free, and an EUPHORIA
  subscription starts only from the reader's own checkout.
- Stopping Substack renewals ends a billing arrangement the reader agreed to. Say so plainly and in advance, and
  give a date and a contact.
- Anyone who prefers a refund of their unused Substack time can have one through Substack or the connected Stripe
  account. Then withdraw their EUPHORIA grant.
- The legal review of `/subscription-terms` (launch checklist §3) should cover the switch.

Email template (edit freely):

> **Subject: EUPHORIA is moving to its own home, and your paid time comes with you**
>
> Hi,
>
> From [date], new EUPHORIA chapters are published at euphoriauniverse.com instead of here.
>
> **You keep everything you've paid for.** Your subscription is paid through [their date]. That time is already
> waiting for you on EUPHORIA, free:
> 1. Sign up at euphoriauniverse.com/account/signup **with this email address**.
> 2. Open the verification email and press "Confirm my email" while signed in.
>
> **Your Substack subscription will not renew.** We're turning off renewals on [date], so you won't be charged here
> again. If you'd like to keep supporting EUPHORIA after [their date], you can subscribe on the new site:
> US$4.99/month or US$49.99/year, plus any tax where you live. If you subscribe before [their date], your first
> payment waits until then.
>
> Prefer a refund for the unused time instead? Reply to this email.
>
> Thank you for being here from the start,
> [name]
