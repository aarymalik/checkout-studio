/**
 * The five numbers at the bottom of a checkout.
 *
 * Every stage before this produces one component — what the products come to,
 * what a coupon takes off, what delivery costs, what the tax is. This adds
 * them up, and it is the only place in the quote that decides what will
 * actually be charged.
 *
 * ## This is the "once, at the end"
 *
 * docs/stripe-integration.md: "Rounding is applied once, at the end, per
 * currency." The end is here. Each component arrived as a whole number of
 * minor units, because the contract says every amount is one, and no
 * component was rounded to what its currency will *accept* — that was left
 * alone on purpose so the rule could be applied exactly once, to the figure
 * being charged.
 *
 * For most currencies `roundToCharge` changes nothing, because every integer
 * is chargeable. It earns its place on the three-decimal currencies and on
 * ISK, where Stripe takes only every tenth or every hundredth minor unit.
 *
 * ## Where the lines and the total can disagree, and why that is the least
 * bad answer
 *
 * A merchant may author a BHD price of 1995 — 1.995 dinar — which Stripe
 * cannot settle. The lines then add up to something the total has to be
 * rounded away from, and a customer reading carefully could find the column
 * off by up to one chargeable step.
 *
 * Three things would each be nice and only two can be true at once: that the
 * lines sum to the subtotal, that the components sum to the total, and that
 * the total is chargeable. This keeps the first — the subtotal is the honest
 * truth about the cart — and the third, because the total is what the
 * customer pays and it must be a figure Stripe will take.
 *
 * The gap closes properly one step upstream: a price that cannot be charged
 * should not be publishable, which is step 12's pre-publish validation. It is
 * recorded in phases.md rather than worked around here, because rounding a
 * merchant's price behind their back is how a shop quietly sells at the wrong
 * figure.
 */

import { roundToCharge } from "./currency"

export interface QuoteAmounts {
  subtotal: number
  /** Positive. The quote carries a discount positive and shows it negative. */
  discount: number
  shipping: number
  tax: number
  total: number
}

export interface TotalsInput {
  currency: string
  subtotal: number
  discount?: number
  shipping?: number
  /**
   * Absent when no tax is charged.
   *
   * `included` is not a label on the figure, it decides the sum. Where the
   * prices already contain the tax, the subtotal is the whole of what is
   * owed and adding the tax to it charges it twice — a £100 price inclusive
   * of twenty per cent becomes £116.67 and the customer is billed for
   * reading the page.
   *
   * It is a field of the tax rather than a flag beside it so that an amount
   * cannot be passed without saying which kind it is. The first version took
   * a bare number, and the quote that assembled it double-counted on its
   * first inclusive cart.
   */
  tax?: { amount: number; included: boolean }
}

/**
 * Every component has to be a whole number of minor units, and not negative.
 *
 * These are invariants between this module and the ones above it, not
 * anything a customer can reach — selections carry no amounts. So a breach is
 * a bug in our own arithmetic, and it throws: a quote that silently clamped a
 * nonsense figure would charge somebody that figure, and the alternative to
 * failing here is failing at the bank.
 */
function check(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `A quote's ${name} must be a whole number of minor units: ${String(value)}`,
    )
  }

  return value
}

/**
 * Adds the components up and rounds the result to something Stripe will take.
 *
 * A discount is given positive and subtracted here, which is how the contract
 * carries it and how the Order Summary renders it. It can never exceed the
 * subtotal, because the stage that produced it caps it at what it applies to,
 * and a total below nothing is refused rather than clamped for the same
 * reason the checks above throw.
 *
 * Tax is added only when it is not already in the prices. Either way the
 * quote reports it, because a customer is entitled to know how much of what
 * they paid was tax whether or not it was ever a separate figure.
 */
export function totalsFor(input: TotalsInput): QuoteAmounts {
  const subtotal = check("subtotal", input.subtotal)
  const discount = check("discount", input.discount ?? 0)
  const shipping = check("shipping", input.shipping ?? 0)
  const tax = check("tax", input.tax?.amount ?? 0)
  const owedOnTop = input.tax?.included === true ? 0 : tax

  if (discount > subtotal) {
    throw new RangeError(
      `A discount of ${String(discount)} is more than a subtotal of ${String(subtotal)}`,
    )
  }

  return {
    subtotal,
    discount,
    shipping,
    tax,
    total: roundToCharge(subtotal - discount + shipping + owedOnTop, input.currency),
  }
}
