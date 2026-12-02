/**
 * How an amount is written down, per currency.
 *
 * Every amount in this product is an integer in minor units: 1999, never
 * 19.99. Floating point cannot hold a price, and a checkout that adds a penny
 * to one order in a thousand is a checkout nobody can reconcile. This module
 * answers the one question that makes those integers mean anything — how many
 * of them make one of the units a customer would say out loud.
 *
 * ## Why this is not simply ISO 4217
 *
 * ISO 4217 gives every currency an exponent, and `Intl.NumberFormat` ships
 * that data in every runtime we deploy to. Asking it is smaller than a table
 * of 135 currencies and right about the ones this product has never seen, so
 * that is what happens here for all but three of them.
 *
 * The three are the reason this module exists rather than a one-line call.
 * An amount is stored as the integer Stripe will be sent, because that is the
 * number we charge, and Stripe departs from ISO in three places:
 *
 * - **ISK** — "ISK transitioned to a zero-decimal currency, but backward
 *   compatibility requires you to represent it as a two-decimal value, where
 *   the decimal amount is always `00`." ISO now says nought; we store ×100.
 * - **UGX** — the same sentence, for the same reason.
 * - **HUF** — "Stripe treats HUF as a zero-decimal currency for payouts, even
 *   though you can charge two-decimal amounts." Payouts are not stored here;
 *   charges are, and they are ×100.
 *
 * TWD is in Stripe's special-case table too, for payouts alone, and ISO
 * already gives it two decimal places. It needs nothing and is named here so
 * the next person to read that table does not think it was missed.
 *
 * ## Storage and display are different questions
 *
 * This is the *storage* figure, and it is not always the number of decimal
 * places to show. ISK is the clear case: amounts are stored ×100, and yet
 * `5 kr` is written with no decimal part at all, because a króna has no
 * fractional part to write. So a formatter divides by the number here and
 * then lets `Intl` choose the digits, rather than assuming the two agree.
 *
 * They agree for every currency but these three, which is exactly why getting
 * it wrong went unnoticed: it reads as correct until somebody prices a page in
 * forint.
 */

/** Currencies stored differently from how ISO 4217 writes them. See above. */
const STRIPE_OVERRIDES = new Map<string, number>([
  ["ISK", 100],
  ["UGX", 100],
  ["HUF", 100],
])

/** ISO 4217's own default, for a code that is well formed but unknown. */
const DEFAULT_EXPONENT = 2

/**
 * How many minor units make one major unit of this currency.
 *
 * `1` for the yen, `100` for the pound, `1000` for the dinar — and `100` for
 * the three currencies above, whatever ISO says about them.
 *
 * Throws a `RangeError` for a code `Intl` cannot parse, which is anything that
 * is not three letters. Callers decide what to do with that, and they decide
 * differently on purpose: a formatter can degrade to showing the raw figure,
 * because the cost of being wrong is an ugly line on a screen. Anything that
 * charges somebody must not, because the cost of being wrong is a bill a
 * hundred times too large.
 */
export function minorUnitsPerMajor(currency: string): number {
  const code = currency.toUpperCase()

  const override = STRIPE_OVERRIDES.get(code)
  if (override !== undefined) return override

  const { maximumFractionDigits } = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
  }).resolvedOptions()

  /*
   * Optional in the type, because a plain number format need not resolve one.
   * A currency format always does, and two is the right fallback regardless.
   */
  return 10 ** (maximumFractionDigits ?? DEFAULT_EXPONENT)
}
