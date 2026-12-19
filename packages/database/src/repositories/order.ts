import "server-only"

import { Prisma, prisma } from "../client"

/**
 * The record that a customer paid.
 *
 * docs/stripe-integration.md § Order Creation: within one transaction,
 * create the Order, create its OrderItems, mark the coupon redeemed. All of
 * it or none of it — an order whose lines did not land is a sale nobody can
 * fulfil, and a coupon marked redeemed beside an order that rolled back is a
 * discount somebody lost without buying anything.
 *
 * ## The constraint is the idempotency
 *
 * "The uniqueness constraint on `stripePaymentIntentId` is the last line of
 * defense. Application-level idempotency can lose a race; a database
 * constraint cannot." Two deliveries of one `payment_intent.succeeded`,
 * arriving together, both find no order and both insert. One of them loses,
 * and losing is the correct outcome rather than an error: the answer to
 * "has this payment been recorded" is yes, by the other one.
 *
 * So a duplicate comes back as the order that already exists, with
 * `created: false`. A caller that fires a confirmation email on `true`
 * sends exactly one however many times Stripe delivers the event.
 *
 * ## The session is closed by the same transaction
 *
 * A session whose payment produced an order is `completed`, and nothing
 * else may be quoted or paid against it. Doing that in a second statement
 * afterwards would leave a window where an order exists and the cart that
 * made it is still open.
 *
 * ## The evidence travels with the money
 *
 * `ip` and `userAgent` are copied from the session rather than asked for
 * again, because they were recorded when the customer was actually there.
 * docs/database.md keeps them with the financial record, on the financial
 * record's retention, since answering a dispute months later is the whole
 * reason they exist.
 */

export interface NewOrderItem {
  nodeId: string
  kind: "product" | "bump" | "shipping" | "discount" | "tax"
  label: string
  quantity: number
  unitAmount: number
  amount: number
}

export interface NewOrder {
  checkoutSessionId: string
  pageId: string
  revisionId: string
  stripeAccountId: string
  stripePaymentIntentId: string

  currency: string
  subtotal: number
  discount: number
  tax: number
  shipping: number
  total: number

  items: readonly NewOrderItem[]
}

export interface RecordedOrder {
  id: string
  /** False when this payment already had an order. Side effects go here. */
  created: boolean
}

export const orderRepository = {
  /**
   * Records an order for a payment, once.
   *
   * Everything in one transaction, and the coupon only inside it. A hold
   * that became a redemption beside an order that then failed to write
   * would be a discount spent on nothing.
   */
  async record(order: NewOrder): Promise<RecordedOrder> {
    try {
      return await prisma.$transaction(async (tx) => {
        const session = await tx.checkoutSession.update({
          where: { id: order.checkoutSessionId },
          data: { status: "completed" },
          select: { ip: true, userAgent: true },
        })

        const created = await tx.order.create({
          data: {
            pageId: order.pageId,
            revisionId: order.revisionId,
            checkoutSessionId: order.checkoutSessionId,
            stripeAccountId: order.stripeAccountId,
            stripePaymentIntentId: order.stripePaymentIntentId,
            currency: order.currency,
            subtotal: order.subtotal,
            discount: order.discount,
            tax: order.tax,
            shipping: order.shipping,
            total: order.total,
            ip: session.ip,
            userAgent: session.userAgent,
            items: { create: order.items.map((item) => ({ ...item })) },
          },
          select: { id: true },
        })

        /*
         * Only a hold this session is still holding. A redemption that was
         * released, or one that belongs to somebody else's session, is not
         * this order's to spend — and `updateMany` rather than `update`
         * because a cart with no coupon has nothing here at all.
         */
        await tx.couponRedemption.updateMany({
          where: { checkoutSessionId: order.checkoutSessionId, status: "held" },
          data: { status: "redeemed", orderId: created.id },
        })

        return { id: created.id, created: true }
      })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error
      }

      /*
       * Another delivery of the same event got there first. The order it
       * made is the answer; anything else would be a second record of one
       * payment, which is the thing the constraint exists to prevent.
       */
      const existing = await prisma.order.findUnique({
        where: { stripePaymentIntentId: order.stripePaymentIntentId },
        select: { id: true },
      })

      if (existing === null) throw error

      return { id: existing.id, created: false }
    }
  },
}
