import { authenticate, refundOrder, route } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"
import { z } from "zod"

import { getEnv } from "../../../../../env"

/**
 * Sending a customer's money back.
 *
 * docs/stripe-integration.md § Refunds, which writes the path as
 * `/api/v1/orders/{id}/refund`. Nothing else in this application is
 * versioned that way, so it is not versioned here either — the same note
 * the Connect route carries, recorded in docs/phases.md.
 *
 * Deliberately thin. Who may refund, how much is left, what Stripe is
 * asked and what the order then says are all `refundOrder`'s, tested
 * against a real database and a stubbed Stripe there. What is only true
 * over HTTP is here: which refusal becomes which status, and the sentence
 * a merchant reads.
 *
 * ## Under the order, not under the project
 *
 * An order id is the only thing the dashboard has when a merchant presses
 * the button, and the project is reached from it. A project id in the path
 * would be a second claim to check against the first rather than a fact
 * anything needs.
 */

const body = z.object({
  /**
   * Minor units. Left out, everything still outstanding.
   *
   * A whole positive number: Stripe reads a zero as a refund of nothing,
   * and "refund £0" is a request nobody means to make.
   */
  amount: z.int().positive().optional(),
  /** Stripe's own three. A merchant's own words are not one of them. */
  reason: z.enum(["duplicate", "fraudulent", "requested_by_customer"]).optional(),
})

export const POST = route(
  {
    authenticate,
    body,
    /*
     * Money leaving a merchant's balance, asked for by a person pressing a
     * button. Sized for a support shift working through a morning's
     * refunds rather than for anything automated — and this is the limit a
     * stolen session runs into, which is the other reason it is low.
     */
    rateLimit: { scope: "orders.refund", limit: 60, windowSeconds: 60 * 60 },
  },
  async ({ body: asked, params, userId }) => {
    const orderId = params["orderId"]

    if (orderId === undefined || orderId === "") throw Errors.resource.notFound("Order")

    const result = await refundOrder(
      { userId },
      {
        orderId,
        ...(asked.amount === undefined ? {} : { amount: asked.amount }),
        ...(asked.reason === undefined ? {} : { reason: asked.reason }),
      },
      { secretKey: getEnv().STRIPE_SECRET_KEY },
    )

    if (result.ok) {
      return {
        refund: { id: result.refundId, amount: result.amount, status: result.status },
        /*
         * False when the webhook confirming the refund arrived before this
         * answer did, so the order already says what came back rather than
         * that something is on its way. The dashboard refetches either way;
         * this is only so a log can tell the two apart.
         */
        marked: result.marked,
      }
    }

    if (result.reason === "not-found") throw Errors.resource.notFound("Order")

    if (result.reason === "too-much") {
      /*
       * On the amount field, because that is what has to change — including
       * when nothing is outstanding and no amount will do, where the figure
       * says so better than a sentence about the order's status would.
       */
      throw Errors.validation.invalidInput([
        {
          path: "amount",
          code: "exceeds_refundable",
          message: `Only ${String(result.outstanding)} is left to refund on this order.`,
        },
      ])
    }

    /*
     * No money moved. Whether that is the merchant's to act on or ours is
     * the upstream status's answer, and the catalog entry makes it.
     */
    throw Errors.payment.refundRefused(result.status, result.message)
  },
)
