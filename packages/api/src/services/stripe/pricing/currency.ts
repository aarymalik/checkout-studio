/**
 * How many minor units Stripe will accept in a charge, per currency.
 *
 * docs/stripe-integration.md: "Rounding is applied once, at the end, per
 * currency. Zero-decimal currencies (JPY, KRW) and three-decimal currencies
 * (BHD, KWD) are handled by currency metadata, not by assuming two decimals."
 * This module is that metadata, and `roundToCharge` is that one rounding.
 *
 * ## Granularity, not the exponent
 *
 * The obvious thing to export is how many decimal places a currency has. It
 * is the wrong thing, because what the pricing engine actually needs to know
 * is the smallest step it is allowed to land on, and for three currencies
 * that is not one minor unit:
 *
 * ```
 * USD   1     cents, and every integer is chargeable
 * JPY   1     the minor unit is the yen; 1999 is ¥1999, not ¥19.99
 * BHD  10     thousandths, but Stripe settles at two decimals
 * ISK 100     written ×100 with the last two digits always 00
 * ```
 *
 * A caller that knew only the exponent would have to rediscover each of those
 * rules, and the one that got it wrong would undercharge by a factor of ten
 * without anything failing. One number answers it instead.
 *
 * ## Where the numbers come from
 *
 * How many minor units make a major one is `minorUnitsPerMajor`, in
 * `@checkout-studio/utils`, which is also what the checkout plugin formats
 * with. One module asks `Intl` and one module holds Stripe's departures from
 * ISO 4217, so a price that is charged and the same price on a screen cannot
 * disagree about what their integer means.
 *
 * The table below is a *second* Stripe fact and not a copy of that one, which
 * is worth saying because two of its three rows look identical. Storage and
 * granularity are different questions, and HUF is where they come apart:
 *
 * ```
 *        stored as   chargeable in   because
 * ISK    ×100        100s            "You can't charge fractions of ISK"
 * UGX    ×100        100s            the same sentence, for UGX
 * HUF    ×100        1s              charges are ordinary two-decimal ones
 * ```
 *
 * So HUF is an override there and not an exception here. TWD is in Stripe's
 * special-case table as well, for payouts alone, and needs nothing in either
 * place; it is named so the next person to read that table does not think it
 * was missed.
 *
 * ## A caveat worth writing down
 *
 * Stripe's currencies page documents the special cases above, but no longer
 * documents three-decimal currencies at all, and the zero-decimal list it
 * refers to did not render when I read it. The three-decimal rule — BHD, JOD,
 * KWD, OMR and TND, amounts rounded so the last digit is 0 — therefore rests
 * on secondary sources and on a section that page used to carry.
 *
 * It is not guesswork: `Intl` independently agrees that those five currencies
 * have three decimal places, which is the half that decides the exponent, and
 * only the trailing zero rests on the older wording. If Stripe begins
 * accepting a final digit other than 0, this becomes one conservative
 * rounding step rather than a rejected charge.
 */

import { minorUnitsPerMajor } from "@checkout-studio/utils"

/** Currencies Stripe will not take every integer of. The value is the step. */
const STRIPE_EXCEPTIONS = new Map<string, number>([
  ["ISK", 100],
  ["UGX", 100],
])

/** Stripe settles three-decimal currencies at two, so the last digit must be 0. */
const THREE_DECIMAL_GRANULARITY = 10

/** Every other currency: each minor unit is chargeable on its own. */
const SINGLE_MINOR_UNIT = 1

/** A thousand minor units to the major one is what "three-decimal" means. */
const THREE_DECIMAL_UNITS = 1000

/**
 * The smallest amount, in minor units, that Stripe will accept for a currency.
 *
 * Every chargeable amount is a multiple of this. Throws a `RangeError` for a
 * currency code that is not three letters.
 */
export function chargeGranularity(currency: string): number {
  const code = currency.toUpperCase()

  const exception = STRIPE_EXCEPTIONS.get(code)
  if (exception !== undefined) return exception

  return minorUnitsPerMajor(code) === THREE_DECIMAL_UNITS
    ? THREE_DECIMAL_GRANULARITY
    : SINGLE_MINOR_UNIT
}

/**
 * An amount in minor units, rounded to something Stripe will take.
 *
 * This is the "once, at the end" of the rounding rule. Percentages make
 * fractions — ten per cent off 1999 is 199.9 — and every one of them is
 * carried unrounded until the total is known, because rounding each line and
 * then adding them is how a total stops matching the lines above it.
 *
 * Halves go away from zero, so a discount and a charge of the same size round
 * to the same magnitude. Discounts can arrive negative; a rounded nothing is
 * `0` rather than `-0`, which would otherwise survive into JSON and into a
 * signature.
 *
 * Throws a `RangeError` on a non-finite amount. A `NaN` total means the
 * arithmetic above went wrong, and the one thing worse than failing here is
 * sending it to Stripe. The *size* of an amount is not checked: Stripe's
 * minimum and maximum are per-currency and per-payment-method, and they
 * belong where the intent is created, not where a number is rounded.
 */
export function roundToCharge(amount: number, currency: string): number {
  if (!Number.isFinite(amount)) {
    throw new RangeError(`Cannot charge a non-finite amount: ${String(amount)}`)
  }

  const granularity = chargeGranularity(currency)
  const magnitude = Math.round(Math.abs(amount) / granularity) * granularity

  if (magnitude === 0) return 0
  return amount < 0 ? -magnitude : magnitude
}
