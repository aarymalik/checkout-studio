import { orderRepository } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

import { retrieveCharge } from "../../charges/retrieve"
import type { StripeEvent } from "../event"
import { objectIdIn } from "./payload"

/**
 * Money going back out of an order.
 *
 * docs/stripe-integration.md § Refunds: "The order status is updated by
 * webhook, not by the API response — the same trust rule as payment." It is
 * also the only route that catches a refund the merchant made from Stripe's
 * own dashboard, which never touches our API at all.
 *
 * ```
 * read the charge's id     from data.object, as every handler does
 * retrieve it              the figure, never the payload's
 * find the order           by the payment the charge settled
 * record                   set, not add, because Stripe counts the total
 * ```
 *
 * ## Nothing here is a reason to page anybody
 *
 * A refund is the merchant doing something deliberate, so the ways this
 * ends quietly are all ordinary. A charge with no payment behind it, or a
 * payment with no order of ours, is somebody else's; a figure smaller than
 * the one we hold is two deliveries arriving backwards. Each is logged and
 * returns. Only Stripe refusing to describe the charge is raised, because a
 * retry of that one could succeed.
 *
 * ## Retrying is safe
 *
 * Everything before the write is a read, and the write sets a running total
 * rather than adding to one, so a delivery that failed halfway can run
 * again from the top and land in the same place.
 */

export interface ChargeHandlerOptions {
  /** The platform's own key. Direct charges need no merchant's. */
  secretKey: string
}

export async function handleChargeRefunded(
  event: StripeEvent,
  options: ChargeHandlerOptions,
): Promise<void> {
  if (event.account === null) {
    throw new Error(`Event ${event.id} is about no connected account`)
  }

  const chargeId = objectIdIn(event.payload)

  if (chargeId === null) {
    throw new Error(`Event ${event.id} names no charge`)
  }

  const retrieved = await retrieveCharge(chargeId, event.account, options.secretKey)

  if (!retrieved.ok) {
    throw new Error(`Stripe would not describe ${chargeId}: ${retrieved.message}`)
  }

  const intentId = retrieved.value.paymentIntentId

  if (intentId === null) {
    /*
     * A charge made without an intent, which ours never are. The merchant's
     * account is theirs to take payments on by any means they like.
     */
    logger.info("webhook.refund.not_ours", { chargeId, account: event.account })

    return
  }

  const outcome = await orderRepository.recordRefund({
    stripePaymentIntentId: intentId,
    amountRefunded: retrieved.value.amountRefunded,
  })

  if (outcome === "unknown") {
    logger.info("webhook.refund.not_ours", { chargeId, intentId, account: event.account })

    return
  }

  /*
   * `stale` is two refunds delivered backwards, and the later one already
   * recorded the larger total. Nothing was written and nothing should have
   * been, so it is a line in the log rather than a failed row.
   */
  logger.info("webhook.refund.handled", {
    chargeId,
    intentId,
    amountRefunded: retrieved.value.amountRefunded,
    outcome,
  })
}
