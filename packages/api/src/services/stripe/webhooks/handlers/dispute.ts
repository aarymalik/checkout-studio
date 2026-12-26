import { notificationRepository, orderRepository } from "@checkout-studio/database"
import type { DisputeStatus } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

import type { EmailSender } from "../../../auth/email"
import { disputeRaisedEmail } from "../../../orders/messages"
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
 * tell the merchant        only when the dispute is newly open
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
 * ## Who is told, and when
 *
 * The notice goes out on the recorded state rather than on the event, for the
 * same reason the write does. A `created` redelivered after the dispute was
 * won would otherwise send a merchant a deadline for something already
 * settled, and a `closed` would announce a chargeback that is over. So
 * `disputeStatus === "open"` is the condition, and it holds for exactly the
 * deliveries where somebody still has evidence to file.
 *
 * `outcome === "recorded"` is asked as well, because `stale` wrote nothing. A
 * delivery that arrived behind the one that settled the dispute has nothing
 * to announce.
 *
 * ## Retrying is safe, and may tell somebody twice
 *
 * Everything before the write is a read, and the write sets a state rather
 * than moving one, so a delivery that failed halfway can run again from the
 * top and land in the same place.
 *
 * The email is not idempotent, and is sent last for that reason. A send that
 * throws leaves the status written and the row failed, so a retry re-sends,
 * and a merchant can be told twice about one chargeback. That is the
 * direction worth erring in: the alternative is swallowing the failure, and a
 * chargeback notice nobody receives is the thing this whole path exists to
 * prevent.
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
  /** How the merchant is told. Injected, because the key belongs to the app. */
  email: EmailSender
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

  if (disputeStatus !== "open" || outcome !== "recorded") {
    return
  }

  await tell(
    {
      disputeId,
      intentId,
      reason: retrieved.value.reason,
      evidenceDueBy: retrieved.value.evidenceDueBy,
    },
    options.email,
  )
}

/** What the notice is about, beyond what the order itself says. */
interface Raised {
  disputeId: string
  intentId: string
  reason: string
  evidenceDueBy: Date | null
}

/**
 * Tells the merchant, after the row already says it.
 *
 * Deliberately after. The status is the record and the email is how somebody
 * hears about it, so an order is flagged whether or not the message goes —
 * and if the message does not go, the row fails and says why, which is what a
 * retry has to work from.
 */
async function tell(raised: Raised, email: EmailSender): Promise<void> {
  const notice = await orderRepository.findDisputeNotice(raised.intentId)

  if (notice === null) {
    /*
     * The write a moment ago proves a row was there, so this is a project
     * disconnected or an order removed in between. Nothing to retry toward,
     * and nothing a merchant can be told, so it is a line rather than a
     * throw.
     */
    logger.warn("webhook.dispute.nobody_to_tell", { ...raised })

    return
  }

  /*
   * The dashboard first, because it is the channel that cannot be refused.
   *
   * It needs no address — a merchant reaches it by signing in — so it is
   * written before the address is even looked at, and it is a local write
   * rather than somebody else's API. When Resend is down this is what the
   * merchant still has, which is the whole point of § Disputes asking for
   * two channels rather than one.
   *
   * It carries what a one-line notice needs and nothing about the customer.
   * The order is where their name and address live, under the financial
   * record's retention; a notification row has no such story.
   */
  const notificationId = await notificationRepository.create({
    userId: notice.userId,
    kind: "order.disputed",
    entityType: "Order",
    entityId: notice.orderId,
    projectId: notice.projectId,
    metadata: {
      projectName: notice.projectName,
      currency: notice.currency,
      total: notice.total,
      reason: raised.reason,
      evidenceDueBy: raised.evidenceDueBy === null ? null : raised.evidenceDueBy.toISOString(),
    },
  })

  if (!notice.emailVerified) {
    /*
     * An unproven address is not a channel for somebody's chargeback. What
     * the email carries — what the project is called, what the customer
     * paid, what they were called — is the merchant's own business, and an
     * address nobody has proven may not be theirs.
     *
     * Only the email stops here. The notice above has already landed, which
     * is the answer to the thing that used to be wrong with this branch: it
     * withheld both channels over a fault in one of them.
     *
     * Near-always proven in practice: an account holding orders signed in to
     * publish the checkout that took them. Near is not always.
     */
    logger.warn("webhook.dispute.address_unverified", {
      ...raised,
      orderId: notice.orderId,
      notificationId,
    })

    return
  }

  const composed = disputeRaisedEmail({
    projectName: notice.projectName,
    pageTitle: notice.pageTitle,
    orderId: notice.orderId,
    currency: notice.currency,
    total: notice.total,
    amountRefunded: notice.amountRefunded,
    reason: raised.reason,
    evidenceDueBy: raised.evidenceDueBy,
    fullName: notice.fullName,
  })

  await email.send({
    to: notice.email,
    subject: composed.subject,
    text: composed.text,
    html: composed.html,
  })

  /*
   * The address is not logged. docs/security.md keeps one out of the logs,
   * and the order it belongs to is enough to find whoever was written to.
   */
  logger.info("webhook.dispute.merchant_told", {
    ...raised,
    orderId: notice.orderId,
    projectId: notice.projectId,
    notificationId,
  })
}
