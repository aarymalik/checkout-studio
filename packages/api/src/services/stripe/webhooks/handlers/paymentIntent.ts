import { checkoutSessionRepository, orderRepository } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"
import { Errors } from "@checkout-studio/utils"

import { retrieveIntent } from "../../intents/retrieve"
import { verifyPayment } from "../../orders/verify"
import type { StripeEvent } from "../event"

/**
 * Turning a payment that succeeded into an order.
 *
 * The whole of docs/stripe-integration.md § Order Creation, in its order:
 *
 * ```
 * retrieve the intent      never the payload's amount
 * find the session         by the intent, which only ours carry
 * verify                   status, page, revision, currency, amount
 * record                   one transaction, idempotent on the intent
 * ```
 *
 * ## A payment we have no session for is not ours
 *
 * Direct charges put the intent on the merchant's own account, and that
 * account is theirs to use. A merchant taking a payment from their Stripe
 * dashboard, or from another integration entirely, produces exactly this
 * event on exactly this endpoint. There is no session for it and no order to
 * make — ignoring it is the correct answer, not a failure to handle it.
 *
 * It is logged, because the other thing that looks like this is one of our
 * own payments whose session was lost, and that is the orphan charge the
 * reconciliation job exists to catch.
 *
 * ## A mismatch stops everything
 *
 * "Any mismatch → PAYMENT_AMOUNT_MISMATCH, critical, halt, alert." Both
 * sides of every comparison are ours, so a disagreement is never a customer
 * doing something unexpected and never worth retrying: the same two records
 * will disagree the same way for ever. It is raised rather than swallowed so
 * the webhook row keeps the reason and somebody is paged.
 *
 * ## Retrying is safe, which is why it may throw at all
 *
 * Everything before the order is a read. The order itself is idempotent on
 * the payment intent, by a database constraint. So a delivery that failed
 * halfway can be run again from the top without making a second order, and
 * that is what makes a thrown error an acceptable answer here.
 */

export interface PaymentHandlerOptions {
  /** The platform's own key. Direct charges need no merchant's. */
  secretKey: string
  now: Date
}

/** `data.object.id`, read defensively: it arrives from outside. */
function intentIdIn(payload: Record<string, unknown>): string | null {
  const data = payload["data"]
  if (typeof data !== "object" || data === null) return null

  const object = (data as Record<string, unknown>)["object"]
  if (typeof object !== "object" || object === null) return null

  const id = (object as Record<string, unknown>)["id"]

  return typeof id === "string" && id !== "" ? id : null
}

export async function handlePaymentSucceeded(
  event: StripeEvent,
  options: PaymentHandlerOptions,
): Promise<void> {
  if (event.account === null) {
    throw new Error(`Event ${event.id} is about no connected account`)
  }

  const intentId = intentIdIn(event.payload)

  if (intentId === null) {
    throw new Error(`Event ${event.id} names no payment intent`)
  }

  const retrieved = await retrieveIntent(intentId, event.account, options.secretKey)

  if (!retrieved.ok) {
    throw new Error(`Stripe would not describe ${intentId}: ${retrieved.message}`)
  }

  const session = await checkoutSessionRepository.findByIntent(intentId)

  if (session === null) {
    /*
     * Not ours. A merchant's own account is theirs to take payments on, and
     * those arrive here looking exactly like this.
     */
    logger.info("webhook.payment.not_ours", { intentId, account: event.account })

    return
  }

  const checked = verifyPayment(retrieved.value, {
    pageId: session.pageId,
    revisionId: session.revisionId,
    quote: session.quote,
  })

  if (!checked.ok) {
    throw Errors.payment.mismatch(intentId, checked.reason, checked.detail)
  }

  const recorded = await orderRepository.record({
    checkoutSessionId: session.id,
    pageId: session.pageId,
    revisionId: session.revisionId,
    stripeAccountId: event.account,
    stripePaymentIntentId: intentId,
    currency: checked.cart.currency,
    subtotal: checked.cart.subtotal,
    discount: checked.cart.discount,
    tax: checked.cart.tax,
    shipping: checked.cart.shipping,
    total: checked.cart.total,
    items: checked.cart.lineItems,
  })

  /*
   * `created` is what a confirmation email will hang off when there is one
   * to send. Said out loud now because the distinction is the whole point of
   * the constraint, and a second delivery reading as a fresh order in the
   * log would hide the thing it is there to prove.
   */
  logger.info(recorded.created ? "webhook.order.created" : "webhook.order.duplicate", {
    orderId: recorded.id,
    intentId,
    total: checked.cart.total,
  })
}
