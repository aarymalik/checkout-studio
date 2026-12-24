import { orderRepository } from "@checkout-studio/database"
import type { DisputeStatus } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

import { retrieveDispute } from "../../disputes/retrieve"
import type { StripeEvent } from "../event"
import { objectIdIn } from "./payload"

/**
 * A customer's bank asking for their money back.
 *
 * docs/stripe-integration.md § Disputes: `charge.dispute.created` flags the
 * order, the merchant answers from Stripe's own dashboard, and
 * `charge.dispute.closed` records how it went.
 *
 * ```
 * read the dispute's id    from data.object, as every handler does
 * retrieve it              the state it is in, never the payload's
 * find the order           by the payment being disputed
 * record                   a state, not a verb
 * ```
 *
 * ## One handler for both events
 *
 * Because the dispute is retrieved, the name of the event that woke us is
 * not information: `created` and `closed` both end at "this is where the
 * dispute stands now, write it down". A handler per event would be two
 * copies of this one and a third thing to keep in step — and worse, each
 * would be tempted to write the status its own name implies, which is
 * exactly what a late redelivery makes wrong. The event's type is logged,
 * so the two are still told apart by anybody reading.
 *
 * ## Stripe's seven statuses, an order's four
 *
 * Mapped here rather than in `disputes/retrieve.ts`, because it is a fact
 * about our schema and not about the request. The inquiries — Stripe's
 * `warning_…` — are the reason `none` is one of the four: an inquiry that
 * closes without becoming a dispute leaves the order undisputed rather
 * than won.
 *
 * ## Nothing here is a reason to page anybody
 *
 * A dispute against a charge with no payment behind it, or against a
 * payment with no order of ours, is one of the merchant's own, taken some
 * other way on an account that is theirs to use. Each is logged and
 * returns. Three things are raised instead, all of them retryable or worth
 * waking somebody for: Stripe refusing to describe the dispute, an event
 * naming no dispute at all, and a status we have never seen — that last
 * one because guessing at it would write an invented state onto a
 * financial record, and being told is the whole point.
 *
 * ## Retrying is safe
 *
 * Everything before the write is a read, and the write sets a state rather
 * than moving one, so a delivery that failed halfway can run again from the
 * top and land in the same place.
 */

/** Stripe's word for where a dispute stands, against an order's. */
const ORDER_STATUS: Readonly<Record<string, DisputeStatus>> = {
  warning_needs_response: "open",
  warning_under_review: "open",
  warning_closed: "none",
  needs_response: "open",
  under_review: "open",
  won: "won",
  lost: "lost",
}

export interface DisputeHandlerOptions {
  /** The platform's own key. Direct charges need no merchant's. */
  secretKey: string
}

export async function handleChargeDispute(
  event: StripeEvent,
  options: DisputeHandlerOptions,
): Promise<void> {
  if (event.account === null) {
    throw new Error(`Event ${event.id} is about no connected account`)
  }

  const disputeId = objectIdIn(event.payload)

  if (disputeId === null) {
    throw new Error(`Event ${event.id} names no dispute`)
  }

  const retrieved = await retrieveDispute(disputeId, event.account, options.secretKey)

  if (!retrieved.ok) {
    throw new Error(`Stripe would not describe ${disputeId}: ${retrieved.message}`)
  }

  const intentId = retrieved.value.paymentIntentId

  if (intentId === null) {
    /*
     * A dispute against a charge made without an intent, which ours never
     * are. Checked before the status is mapped: a merchant's own dispute
     * in some state we have not seen is not worth failing a row over.
     */
    logger.info("webhook.dispute.not_ours", { disputeId, account: event.account })

    return
  }

  const status = retrieved.value.status

  /*
   * `Object.hasOwn`, because the status is a key into a plain object and a
   * plain object inherits `toString` — a dispute whose status were
   * `constructor` would otherwise find something that is not a state.
   */
  const disputeStatus = Object.hasOwn(ORDER_STATUS, status) ? ORDER_STATUS[status] : undefined

  if (disputeStatus === undefined) {
    throw new Error(`Dispute ${disputeId} is ${status}, which is not a status an order has`)
  }

  const outcome = await orderRepository.recordDispute({
    stripePaymentIntentId: intentId,
    disputeStatus,
  })

  if (outcome === "unknown") {
    logger.info("webhook.dispute.not_ours", { disputeId, intentId, account: event.account })

    return
  }

  /*
   * `stale` is a delivery that arrived behind the one that settled the
   * dispute. Nothing was written and nothing should have been, so it is a
   * line in the log rather than a failed row.
   */
  logger.info("webhook.dispute.handled", {
    disputeId,
    intentId,
    type: event.type,
    status,
    disputeStatus,
    outcome,
  })
}
