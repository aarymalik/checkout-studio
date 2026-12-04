/**
 * What the tax comes to.
 *
 * stripe-integration.md puts v1's tax at "merchant-configured flat or
 * per-region rates, stored in the schema", and the rate is now
 * `settings.tax`. Stripe Tax, which would work the rate out per jurisdiction,
 * is explicitly a later phase.
 *
 * ## Added, or already in there
 *
 * These are two different sums and not a sign flip, which is why the schema
 * makes `inclusive` a required field rather than letting it default:
 *
 * ```
 * exclusive   tax = base × rate ÷ scale
 * inclusive   tax = base × rate ÷ (scale + rate)
 * ```
 *
 * Twenty per cent on a £120 tax-inclusive price is £20, because the £120 is
 * £100 and its tax. Charging £24 — the exclusive sum, on a price that already
 * contained the tax — overstates it on every order, and no total fails to add
 * up while it happens: the quote is internally consistent and simply wrong
 * about how much of it belongs to the government.
 *
 * ## What is taxed
 *
 * The amount the customer actually pays for goods and delivery: the subtotal
 * less the discount, plus the shipping. A discount reduces what is owed, so
 * it reduces the tax owed on it; delivery is a service that is ordinarily
 * taxed alongside what it delivers.
 *
 * Whether a given jurisdiction taxes delivery is not a flat rate's question
 * to answer — that is the per-jurisdiction work Stripe Tax exists to do, and
 * a merchant who needs it is not served by a single number in a page's
 * settings either way.
 *
 * ## No line item
 *
 * One rate produces one figure, which the quote already carries as `tax`, and
 * the Tax Summary renders that when it finds no lines of its own. A line
 * saying the same thing a second time would be a second place to disagree.
 * Per-rate lines are what `kind: "tax"` is there for, and they arrive with
 * per-region rates, which wait on a quote request that carries an address.
 */

import { RATE_SCALE, type TaxSettings } from "@checkout-studio/schema"

export interface TaxableAmounts {
  subtotal: number
  discount: number
  shipping: number
}

/**
 * The tax on these amounts, in minor units.
 *
 * Rounded to a whole minor unit and not to what the currency will accept, for
 * the reason the discount is: the total is the thing being charged, so
 * `roundToCharge` belongs to the stage that assembles it, and rounding a
 * component to a granularity as well would be the same rounding twice.
 *
 * Throws on a base that is not a whole number of minor units. Nothing a
 * customer sends reaches this — selections carry no amounts — so a breach is
 * our own arithmetic, and a tax worked out from a nonsense figure is a figure
 * somebody is charged.
 */
export function taxFor(amounts: TaxableAmounts, settings: TaxSettings): number {
  const base = amounts.subtotal - amounts.discount + amounts.shipping

  if (!Number.isInteger(base) || base < 0) {
    throw new RangeError(`Cannot tax a base of ${String(base)}`)
  }

  const divisor = settings.inclusive ? RATE_SCALE + settings.rate : RATE_SCALE

  return Math.round((base * settings.rate) / divisor)
}
