import type { ListedCharge } from "../charges/list"

import type { NewDiscrepancy, ReconcilableOrder } from "@checkout-studio/database"

/**
 * What Stripe took against what we recorded.
 *
 * docs/stripe-integration.md § Reconciliation, the middle of the diagram:
 * charge without an order, order without a charge, amount mismatch, refund
 * not reflected. This is that comparison and nothing else — no reads, no
 * writes, no clock. Everything it concludes follows from the two listings it
 * is handed, which is what makes every one of these cases testable without a
 * Stripe account or a database.
 *
 * ## Both listings must be complete
 *
 * Neither `ChargeListing.truncated` nor `OrderListing.truncated` is checked
 * here, because a truncated listing is not something to compare carefully —
 * it is something not to compare at all. The caller records a failed run.
 * Handing a truncated listing to this function produces a confident, wrong
 * answer about the merchants who are busiest.
 *
 * ## The join is the payment intent
 *
 * Not the window, and not the amount. A charge's `created` is when the
 * payment happened; an order's `createdAt` is when the webhook handler wrote
 * the row, which can be the better part of two days later on a delivery that
 * had to be retried. Matching on time would make one correctly recorded
 * payment into an orphan charge in one window and a phantom order in the
 * next. The intent is the one thing both sides agree on.
 */

/**
 * An unmatched charge is not yet a discrepancy.
 *
 * This is the one question the two listings cannot settle between them. A
 * succeeded charge with a payment intent and no order of ours is either the
 * case the whole architecture exists to prevent — a customer paid and we have
 * no record — or a payment the merchant took through their own integration on
 * an account that is theirs to use for anything.
 *
 * Guessing either way is wrong in a way that matters. Calling them all orphans
 * would page on-call every hour for every merchant who also sends invoices,
 * and an alert that fires constantly is an alert nobody reads — which costs us
 * precisely the one alert the spec cares most about. Calling none of them
 * orphans is worse.
 *
 * So they come back named rather than classified. The intent's metadata says
 * whose payment it was — `intents/create.ts` writes `pageId` on every intent
 * we open — and reading it is one API call per unmatched charge, which in a
 * healthy account is no calls at all and in a broken one is exactly where the
 * budget should go. That call belongs to the caller; this function makes none.
 */
export interface Comparison {
  /**
   * Everything the two listings settle on their own.
   *
   * Charges in listing order first, then the orders nothing matched. A stable
   * order so that a report reads the same way twice.
   */
  discrepancies: NewDiscrepancy[]
  /** Succeeded charges with an intent and no order. See above. */
  unmatchedCharges: UnmatchedCharge[]
}

/**
 * A charge with an order to look for and none found.
 *
 * The intent is non-null by construction: a charge without one was taken
 * some other way and is never a question. Narrowing it here rather than
 * leaving the caller to re-check a case that cannot reach it — the
 * alternative is an unreachable branch in everything downstream.
 */
export type UnmatchedCharge = ListedCharge & { paymentIntentId: string }

/**
 * Stripe writes currencies in lower case and a merchant sets them however
 * they like, so the comparison is between one currency written two ways
 * rather than between two currencies. The same normalisation `verifyPayment`
 * does before an order is ever created.
 */
function sameCurrency(charge: ListedCharge, order: ReconcilableOrder): boolean {
  return charge.currency.toLowerCase() === order.currency.toLowerCase()
}

export function compare(
  charges: readonly ListedCharge[],
  orders: readonly ReconcilableOrder[],
): Comparison {
  const byIntent = new Map<string, ReconcilableOrder>()

  for (const order of orders) {
    byIntent.set(order.stripePaymentIntentId, order)
  }

  const discrepancies: NewDiscrepancy[] = []
  const unmatchedCharges: UnmatchedCharge[] = []
  const matched = new Set<string>()

  for (const charge of charges) {
    /*
     * A charge with no intent is one of the merchant's own, taken some other
     * way on an account that is theirs to use. There is no order of ours to
     * look for, and nothing about it to report.
     */
    const { paymentIntentId } = charge

    if (paymentIntentId === null) continue

    const order = byIntent.get(paymentIntentId)

    if (order === undefined) {
      unmatchedCharges.push({ ...charge, paymentIntentId })
      continue
    }

    matched.add(order.id)

    /*
     * A currency divergence is filed as an amount mismatch, because a
     * discrepancy holds one currency and that one is ours. The row therefore
     * shows two numbers that look comparable and are not; the alert is the
     * point, and `verifyPayment` refuses a currency divergence before an order
     * exists at all, so this is a should-never-happen rather than a case worth
     * a column of its own.
     */
    const comparable = sameCurrency(charge, order)

    if (!comparable || charge.amount !== order.total) {
      discrepancies.push({
        kind: "amount_mismatch",
        stripeChargeId: charge.id,
        orderId: order.id,
        stripeAmount: charge.amount,
        recordedAmount: order.total,
        currency: order.currency,
      })
    }

    /*
     * Reported alongside a wrong total rather than instead of it. They are
     * two separate facts about one payment, each with its own figures, and a
     * reader told only about the total would correct it and believe the
     * payment had reconciled.
     *
     * Skipped entirely when the currencies disagree: two refunded totals
     * denominated differently cannot be compared either, and a second
     * meaningless row would only obscure the first one.
     */
    if (comparable && charge.amountRefunded !== order.amountRefunded) {
      discrepancies.push({
        kind: charge.amountRefunded > order.amountRefunded ? "refund_missing" : "refund_overstated",
        stripeChargeId: charge.id,
        orderId: order.id,
        stripeAmount: charge.amountRefunded,
        recordedAmount: order.amountRefunded,
        currency: order.currency,
      })
    }
  }

  /*
   * An order with no charge behind it. Unambiguous in a way an unmatched
   * charge is not: nothing but our own checkout writes an order, so there is
   * no innocent explanation on the merchant's side.
   */
  for (const order of orders) {
    if (matched.has(order.id)) continue

    discrepancies.push({
      kind: "phantom_order",
      orderId: order.id,
      recordedAmount: order.total,
      currency: order.currency,
    })
  }

  return { discrepancies, unmatchedCharges }
}
