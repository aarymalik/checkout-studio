import "server-only"

import { auditRepository, orderRepository, type TenantContext } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

import { createRefund, type RefundReason } from "../stripe/refunds/create"

/**
 * A merchant sending a customer's money back.
 *
 * docs/stripe-integration.md § Refunds, end to end, less the webhook:
 *
 * ```
 * find the order        scoped to its owner — who may, and which order, in one join
 * what is outstanding   total − what has already come back
 * validate              an amount asked for fits inside that; none means all of it
 * ask Stripe            on the merchant's account, with a key derived below
 * mark it pending       guarded on the figure read above, because the webhook races us
 * write the audit entry who moved the money, and how much
 * ```
 *
 * The status the order ends at is not decided here. § Refunds: "The order
 * status is updated by webhook, not by the API response — the same trust
 * rule as payment." What this writes is only that a refund is on its way.
 *
 * ## Over-refunding is refused here, and again by Stripe
 *
 * "Over-refunding is impossible; the sum is validated server-side." The sum
 * below is that validation. It is not the only one: two requests racing
 * each other both read the same outstanding figure and both pass, and the
 * second is refused by Stripe, which counts against the charge under a lock
 * we do not hold. Ours is what gives a merchant a sentence they can act on
 * instead of a Stripe error code.
 */

/**
 * What makes two requests one refund.
 *
 * `createRefund` leaves this to the caller, because nothing about a refund
 * says whether a second request for the same amount is a retry or a second
 * partial refund. Here it is derived rather than asked for, from the order,
 * what had already come back when we looked, and what is being asked for
 * now.
 *
 * So a double-clicked button, a browser retry, or a request repeated
 * through a proxy all carry the same key and refund once. A genuine second
 * refund of the same amount gets a different key as soon as the first one's
 * webhook moves `amountRefunded`, which is seconds.
 *
 * What it costs: two identical partial refunds asked for before the first
 * has settled collapse into one. A merchant who meant both has to wait for
 * the first, which is a far better failure than refunding twice on a
 * double-click. Minting a key per press in the browser would avoid even
 * that, and is a change the dashboard can make later without this moving —
 * it would arrive as one more field on the request.
 */
function keyFor(orderId: string, refundedAlready: number, amount: number | undefined): string {
  return `refund:${orderId}:${String(refundedAlready)}:${amount === undefined ? "all" : String(amount)}`
}

export interface RefundRequest {
  orderId: string
  /** Minor units. Left out, everything still outstanding. */
  amount?: number
  reason?: RefundReason
}

export type RefundOutcome =
  | {
      ok: true
      refundId: string
      /** What Stripe is actually sending back. */
      amount: number
      /** Stripe's own: `pending`, `succeeded`, `failed`, `canceled`. */
      status: string
      /**
       * False when `charge.refunded` arrived before this answer did, and
       * the order already says what was refunded. Not a failure.
       */
      marked: boolean
    }
  /** No such order, or not one this caller owns. The two are one answer. */
  | { ok: false; reason: "not-found" }
  /** Asked for more than is left, or asked at all when nothing is left. */
  | { ok: false; reason: "too-much"; outstanding: number }
  /** Stripe refused. The money did not move. */
  | { ok: false; reason: "refused"; status: number; message: string }

export interface RefundOptions {
  /** The platform's key. Direct charges are refunded with it plus a header. */
  secretKey: string
}

export async function refundOrder(
  tenant: TenantContext,
  request: RefundRequest,
  options: RefundOptions,
): Promise<RefundOutcome> {
  const order = await orderRepository.findForRefund(tenant, request.orderId)

  if (order === null) return { ok: false, reason: "not-found" }

  const outstanding = order.total - order.amountRefunded

  /*
   * Nothing left and more asked for are the same refusal, carrying the same
   * figure. A merchant told "0 outstanding" knows why without a second
   * sentence for the case, and a dashboard showing the amount it may offer
   * reads one field either way.
   */
  if (outstanding <= 0) return { ok: false, reason: "too-much", outstanding }
  if (request.amount !== undefined && request.amount > outstanding) {
    return { ok: false, reason: "too-much", outstanding }
  }

  const refund = await createRefund(
    {
      paymentIntentId: order.stripePaymentIntentId,
      account: order.stripeAccountId,
      ...(request.amount === undefined ? {} : { amount: request.amount }),
      ...(request.reason === undefined ? {} : { reason: request.reason }),
      idempotencyKey: keyFor(request.orderId, order.amountRefunded, request.amount),
    },
    options.secretKey,
  )

  if (!refund.ok) {
    logger.warn("order.refund.refused", {
      orderId: order.id,
      status: refund.status,
      code: refund.code,
    })

    return { ok: false, reason: "refused", status: refund.status, message: refund.message }
  }

  const mark = await orderRepository.markRefundPending(tenant, order.id, order.amountRefunded)

  await recordRefundAudit(tenant, {
    orderId: order.id,
    projectId: order.projectId,
    refundId: refund.value.id,
    amount: refund.value.amount,
    currency: order.currency,
    refundedBefore: order.amountRefunded,
    ...(request.reason === undefined ? {} : { reason: request.reason }),
  })

  logger.info("order.refund.requested", {
    orderId: order.id,
    refundId: refund.value.id,
    amount: refund.value.amount,
    mark,
  })

  return {
    ok: true,
    refundId: refund.value.id,
    amount: refund.value.amount,
    status: refund.value.status,
    marked: mark === "marked",
  }
}

interface RefundAudit {
  orderId: string
  projectId: string
  refundId: string
  amount: number
  currency: string
  refundedBefore: number
  reason?: RefundReason
}

/**
 * Who sent the money back, and how much.
 *
 * The last line of § Refunds, and the only step here that may fail without
 * the request failing: Stripe has already moved the money by the time this
 * runs, and answering a merchant with a 500 for a refund that happened
 * would have them press the button again. So it is caught and logged at
 * `error`, which is where it gets noticed, rather than thrown.
 *
 * The audit log is append-only at the database — see the
 * append_only_audit_log migration — so there is no repairing a missed entry
 * afterwards. The log line is what a person reconciles from.
 */
async function recordRefundAudit(tenant: TenantContext, entry: RefundAudit): Promise<void> {
  try {
    await auditRepository.record(tenant, {
      action: "order.refund.requested",
      entityType: "Order",
      entityId: entry.orderId,
      projectId: entry.projectId,
      metadata: {
        refundId: entry.refundId,
        amount: entry.amount,
        currency: entry.currency,
        refundedBefore: entry.refundedBefore,
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
      },
    })
  } catch (error) {
    logger.error("order.refund.audit_failed", {
      orderId: entry.orderId,
      refundId: entry.refundId,
      amount: entry.amount,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
