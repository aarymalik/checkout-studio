import { checkoutSessionRepository, orderRepository } from "@checkout-studio/database"
import type { AttemptStatus } from "@checkout-studio/database"
import { logger, metrics } from "@checkout-studio/observability"
import { Errors } from "@checkout-studio/utils"

import { retrieveIntent } from "../../intents/retrieve"
import { verifyPayment } from "../../orders/verify"
import type { StripeEvent } from "../event"
import { classifyFailure } from "./paymentFailure"
import { objectIdIn } from "./payload"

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

export async function handlePaymentSucceeded(
  event: StripeEvent,
  options: PaymentHandlerOptions,
): Promise<void> {
  if (event.account === null) {
    throw new Error(`Event ${event.id} is about no connected account`)
  }

  const intentId = objectIdIn(event.payload)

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
    /*
     * Counted here as well as raised. The money arrived and no order will
     * come out of it, which is the same outcome for the customer as a write
     * that would not land — so both are this counter, told apart by the code.
     * docs/observability.md § Alerting puts a P1 on each of them separately.
     */
    metrics.increment("order_creation_failed_total", { error_code: "PAYMENT_AMOUNT_MISMATCH" })

    throw Errors.payment.mismatch(intentId, checked.reason, checked.detail)
  }

  /*
   * The worst case in the system, per docs/error-handling.md § Order Creation
   * Failure: the customer was charged and our write failed. Caught only to be
   * classified and re-raised — `dispatch` still marks the delivery failed and
   * the retry worker still comes back for it, which is the specified response.
   * What the wrapper adds is a code: a raw database error carries nothing an
   * alert can key on, and this is a P1 that pages for a single occurrence.
   */
  let recorded: Awaited<ReturnType<typeof orderRepository.record>>

  try {
    recorded = await orderRepository.record({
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
  } catch (error) {
    metrics.increment("order_creation_failed_total", { error_code: "ORDER_CREATION_FAILED" })

    throw Errors.payment.orderCreationFailed(
      intentId,
      error instanceof Error ? error.message : String(error),
    )
  }

  /*
   * Counted once per payment, not once per delivery. Stripe retries, and
   * `record` answers a duplicate with the order that already exists — so
   * counting every time through would make a merchant who had one delivery
   * retried look like one who took two payments, in the number an executive
   * dashboard reads as revenue.
   */
  if (recorded.created) {
    metrics.increment("payment_succeeded_total", {
      currency: retrieved.value.currency.toLowerCase(),
      method: retrieved.value.method,
    })

    /*
     * The same event as the line above, without the labels. Both are in
     * docs/observability.md § Checkout & Payments because two dashboards read
     * them — revenue by currency and method, and a plain count of orders — and
     * a panel asking how many orders there were should not have to know what
     * labels the revenue metric carries.
     *
     * What it is not is a second measurement to difference against the first.
     * Neither counts a payment whose order failed to write; that is
     * `order_creation_failed_total`, which is the signal the P1 rule reads.
     */
    metrics.increment("order_created_total")

    /*
     * The same moment again, and the third counter on it, which wants saying
     * plainly. `payment_succeeded_total` is read by a revenue panel,
     * `order_created_total` by an orders panel, and this one is the only one
     * comparable with `checkout_start_total` — the conversion rate is the pair
     * of them, and a reader should not have to know that orders and completed
     * checkouts happen to be the same thing here to divide one by the other.
     */
    metrics.increment("checkout_completed_total")

    /*
     * From the moment we told Stripe what to charge to the moment Stripe
     * recorded it as paid. Both ends are Stripe's own clocks, which is the
     * reason for choosing them: the interval then contains the customer
     * reaching for a card, the issuer, and any bank challenge, and contains
     * none of our delivery or processing latency — that is `webhook_lag_ms`,
     * measured separately, and folding the two together would leave neither
     * able to answer what it is for.
     *
     * Skipped when either stamp is missing, and when the pair runs backwards.
     * A negative duration is not a fast payment and has no place in a
     * histogram; it means two Stripe clocks disagreed, which is worth nothing
     * except not being recorded as a number.
     */
    const started = retrieved.value.createdAt
    const paidAt = event.createdAt

    if (started !== null && paidAt !== null && paidAt.getTime() >= started.getTime()) {
      metrics.histogram("payment_duration_ms", paidAt.getTime() - started.getTime())
    }
  }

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

/**
 * The three `payment_intent` events that are not a success.
 *
 * § Handled Events asks for "record attempt", "record pending state" and
 * "mark abandoned". All three are the session's status, and the repository
 * decides what may move — a paid session never reopens, whichever order the
 * deliveries arrive in.
 *
 * ## Nothing is retrieved from Stripe
 *
 * The success path retrieves because § Order Creation says to: "Never trust
 * the webhook payload's amount — retrieve it." That is a rule about money,
 * and none is read here. What gets written is decided by the event's type,
 * which the signature already covers, so an extra round trip per delivery
 * would buy an answer nothing branches on.
 *
 * The one thing read out of the payload is the intent's id, and it is used
 * only as a key against a unique column of ours. A wrong one finds no
 * session and is logged as somebody else's payment, which is the same thing
 * that happens to a real payment of the merchant's own.
 *
 * ## No account check, unlike the success path
 *
 * That handler needs the account to ask Stripe about the intent and to
 * stamp the order with it. These write nothing that names an account, so
 * there is nothing to check it against: the route has already refused an
 * event whose account nobody has connected, and Stripe emits an event only
 * on the account that owns the object.
 */
async function moveSession(event: StripeEvent, status: AttemptStatus): Promise<void> {
  const intentId = objectIdIn(event.payload)

  if (intentId === null) {
    throw new Error(`Event ${event.id} names no payment intent`)
  }

  const outcome = await checkoutSessionRepository.recordAttempt(intentId, status)

  if (outcome === "unknown") {
    logger.info("webhook.payment.not_ours", { intentId, account: event.account })

    return
  }

  /*
   * `decided` is not a failure. It is a session that was already paid,
   * abandoned or expired when this arrived — a late delivery, or the race
   * between a failure and the retry that succeeded. Logged rather than
   * raised, because the row is where it should be and nobody needs paging.
   */
  logger.info("webhook.payment.attempt", { intentId, type: event.type, status, outcome })
}

/**
 * A declined card. The session reopens, because the customer is still there.
 *
 * "Record attempt, no order" — and the attempt itself is already recorded,
 * permanently, as the `WebhookEvent` row this was dispatched from. There is
 * no second place to put it and no order to make.
 *
 * ## Counted before the session is moved
 *
 * `moveSession` returns early for a payment that is not ours and for a
 * session already decided, and neither of those makes the failure un-happen.
 * A counter that ran after those returns would go quiet precisely when
 * something was wrong with the sessions, which is when the P1 rule on
 * non-decline failures most needs to fire.
 *
 * The raw code is a metric label and a log field, and never reaches the
 * customer: docs/error-handling.md § Decline Mapping, "the raw decline code
 * is logged, it is never shown".
 */
export function handlePaymentFailed(event: StripeEvent): Promise<void> {
  const failure = classifyFailure(event.payload)

  metrics.increment("payment_failed_total", {
    decline_code: failure.code,
    outcome: failure.outcome,
  })

  logger.info("webhook.payment.failed", { type: event.type, ...failure })

  return moveSession(event, "open")
}

/** A bank wants the customer to verify. 3D Secure, per § Failure Modes. */
export function handlePaymentRequiresAction(event: StripeEvent): Promise<void> {
  return moveSession(event, "processing")
}

/** A canceled intent, which Stripe will not revive. */
export function handlePaymentCanceled(event: StripeEvent): Promise<void> {
  /*
   * The one abandonment the server sees. `stage` has a single value because
   * a cancelled intent is by definition a customer who reached the payment
   * step — the earlier stages are a browser closing a tab, which never
   * reaches us. docs/observability.md § Checkout & Payments says which of the
   * funnel is server-side and which is not.
   */
  metrics.increment("checkout_abandoned_total", { stage: "paying" })

  return moveSession(event, "abandoned")
}
