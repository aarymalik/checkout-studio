/**
 * Amounts, as they are shown.
 *
 * ## Minor units, always integers
 *
 * A quote's `total` is 1999, not 19.99. Floating point cannot hold a price:
 * `0.1 + 0.2` is not `0.3`, and a checkout that adds a penny to one order in a
 * thousand is a checkout nobody can reconcile. Stripe carries integers for the
 * same reason, and docs/stripe-integration.md says every amount is computed on
 * the server, so the only arithmetic here is the division that makes 1999 into
 * "£19.99".
 *
 * ## How many make one is not this module's business
 *
 * It used to be, and it was wrong about three currencies. `Intl` is asked for
 * a currency's exponent, which is ISO 4217's, and the amount we hold is the
 * integer Stripe will be sent — and for ISK, UGX and HUF those two disagree.
 * Every price in any of the three rendered a hundred times too large.
 *
 * `minorUnitsPerMajor` is the one place that knows, shared with the pricing
 * engine that produces these amounts, so that a formatter and a charge can
 * never again hold different opinions about what an integer means.
 *
 * The number of decimal places to *write* is still `Intl`'s to choose, and is
 * not always the same figure: ISK is stored ×100 and written with none,
 * because a króna has no fractional part. Dividing and then letting `Intl`
 * format gets both right without either having to know about the other.
 *
 * One consequence is worth knowing before it is reported as a bug. A forint
 * price of 1999 is charged as 19.99 and written as "HUF 20", because Stripe
 * will take fractional forint and Hungary has not circulated one since 1999.
 * The place to refuse that price is where a merchant types it, not here.
 */

import { minorUnitsPerMajor } from "@checkout-studio/utils"

export interface MoneyOptions {
  /** The reader's locale. The server decides the amount; this decides the words. */
  locale?: string
}

/**
 * An amount in minor units, as text.
 *
 * A code `Intl` cannot parse at all — not three letters — throws a
 * `RangeError`, which would take a checkout down over a typo. It falls back to
 * the code and the raw amount: visibly wrong, and legible enough that somebody
 * can see what happened. Nothing is being charged here, which is why degrading
 * is the right answer; the pricing engine lets the same throw through.
 *
 * A code that is well formed but unknown does **not** throw. `ZZZ` formats
 * with two decimal places, which is ISO 4217's own default and the right
 * answer for a currency nobody here has heard of. I wrote the opposite in this
 * comment first, and a test found it.
 */
export function formatMoney(amount: number, currency: string, options: MoneyOptions = {}): string {
  const locale = options.locale ?? "en-GB"

  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
      amount / minorUnitsPerMajor(currency),
    )
  } catch {
    return `${currency.toUpperCase()} ${String(amount)}`
  }
}
