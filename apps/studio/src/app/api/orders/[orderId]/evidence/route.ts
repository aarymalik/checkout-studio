import { assembleDisputeEvidence, authenticate, route } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"

/**
 * Everything a merchant needs to answer a chargeback.
 *
 * docs/stripe-integration.md § Disputes: the package is "assembled
 * automatically", and this is where they collect it. What goes in it, who
 * may read it and what the read leaves behind are all
 * `assembleDisputeEvidence`'s, tested against a real database there. What is
 * only true over HTTP is here: the method, the limit, and which refusal a
 * merchant reads.
 *
 * No cache declaration, because there is nothing to turn off: Next does not
 * cache route handlers unless a `GET` opts in with `dynamic = 'force-static'`,
 * and Cache Components is not enabled in this application. A package of one
 * customer's address and submissions is the last thing that should be served
 * from a cache, so it is worth saying that it is not.
 *
 * ## Under the order, like the refund
 *
 * An order id is the only thing the dashboard has when a merchant opens a
 * dispute. A project id in the path would be a second claim to check against
 * the first rather than a fact anything needs — the note the refund route
 * carries, recorded in docs/phases.md.
 *
 * ## A GET that writes an audit entry
 *
 * Unusual, and deliberate: § Disputes gives a merchant one action under a
 * deadline, and making them POST to read their own order's record would be
 * ceremony in the way of it. The entry is about who looked, not about
 * anything changing, and the service refuses to let it withhold the package.
 */

export const GET = route(
  {
    authenticate,
    /*
     * One merchant working through their disputes, not a page that polls.
     * The package is large and assembling it reads a revision in full, so
     * this is also the figure that keeps a stolen session from walking the
     * orders table for customer addresses.
     */
    rateLimit: { scope: "orders.evidence", limit: 120, windowSeconds: 60 * 60 },
  },
  async ({ params, userId }) => {
    const orderId = params["orderId"]

    if (orderId === undefined || orderId === "") throw Errors.resource.notFound("Order")

    const result = await assembleDisputeEvidence({ userId }, orderId)

    /*
     * An order that is not theirs and an order that does not exist are one
     * answer, as the service makes them: telling them apart would tell a
     * caller which order ids exist.
     */
    if (!result.ok) throw Errors.resource.notFound("Order")

    return { evidence: result.evidence }
  },
)
