import { retryFailedWebhooks, secretsMatch } from "@checkout-studio/api"
import { logger } from "@checkout-studio/observability"

import { getEnv } from "../../../../../env"
import { handlersFor } from "../handlers"

/**
 * Where our own scheduler asks us to try the failures again.
 *
 * docs/stripe-integration.md § Retry & Backlog wants our processing failures
 * "retried independently, so a transient database error does not depend on
 * Stripe retrying". The queue, the schedule, the claim and the drain are all
 * built; this is the thing that calls them, and it is the smallest part.
 *
 * It sits beside the endpoint Stripe delivers to and dispatches against the
 * same handler map, which is why that map is its own module. A retry is only
 * a retry if it takes the path the first attempt took.
 *
 * ## A secret, because a signature cannot work here
 *
 * Everything else under `/api/webhooks/stripe` is authenticated by Stripe's
 * signature over the exact bytes of an event. There is no event here and the
 * caller is not Stripe, so there is nothing to verify — the endpoint is
 * behind a secret we chose instead, offered as a bearer token and compared
 * in constant time. A `===` would return as soon as two bytes differed,
 * which over enough attempts is the secret.
 *
 * What is behind it is worth guarding: an unauthenticated caller could
 * otherwise drain the payment backlog at will, which is a way to flood a
 * merchant's Stripe account with our retries at a moment of its choosing.
 *
 * ## It waits, where the delivery endpoint does not
 *
 * The POST that takes a delivery acknowledges before processing, because
 * Stripe retries anything that is slow and a duplicate payment is the cost.
 * This one does the opposite and answers with what the run did. A scheduler
 * has no such deadline, and the summary is the only way anything finds out
 * that a run abandoned a delivery or could not finish — a 200 sent before
 * the work would make every failure invisible.
 *
 * Two runs overlapping is safe and needs no lock here. `claimDue` hands the
 * second run the rows the first did not take, and a delivery it is working
 * on is not due until its lease expires.
 *
 * ## No cache declaration, and no rate limit
 *
 * `POST` is never cached — only `GET` can opt in, per
 * `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`
 * — so there is nothing to declare. And a 429 would stop the scheduler while
 * letting anybody who has the secret through anyway; the secret is the gate,
 * and a leaked one is rotated rather than throttled.
 */

/**
 * Long enough for a full batch of twenty.
 *
 * Each delivery is a Stripe round trip and a handler, worked one at a time.
 * A platform default of ten seconds would cut a run in half — recoverable,
 * because the unfinished deliveries come back when their leases expire, but
 * it would turn a backlog into something that drains a few rows per run.
 */
export const maxDuration = 60

/** The endpoint this drains. Billing has its own, in Phase 25. */
const SOURCE = "connect" as const

export async function POST(request: Request): Promise<Response> {
  const offered = request.headers.get("authorization") ?? ""

  if (!secretsMatch(offered, `Bearer ${getEnv().WEBHOOK_RETRY_SECRET}`)) {
    /*
     * Warned rather than raised: the likeliest cause by far is a rotation
     * that landed on one side only, and this is a public URL that anything
     * crawling the internet will eventually knock on. What is never logged
     * is the value offered — a near miss written down is a secret written
     * down.
     */
    logger.warn("webhook.retry.refused", { source: SOURCE })

    return Response.json({ error: "This endpoint is not open." }, { status: 401 })
  }

  const now = new Date()

  try {
    const summary = await retryFailedWebhooks({
      source: SOURCE,
      handlers: handlersFor(now),
      now,
    })

    /*
     * `abandoned` should always be zero. Anything else means a delivery was
     * claimed whose type nothing handles any more, which is a handler that
     * went missing in a deploy and will not fix itself.
     */
    logger[summary.abandoned > 0 ? "error" : "info"]("webhook.retry.ran", {
      source: SOURCE,
      ...summary,
    })

    return Response.json(summary)
  } catch (error) {
    /*
     * The drain lets a failure to record an outcome propagate, because that
     * is a database that cannot take writes. A 500 is the right answer: the
     * scheduler should see it, and the deliveries this run had claimed come
     * back when their leases expire rather than being lost.
     */
    logger.error("webhook.retry.failed", {
      source: SOURCE,
      message: error instanceof Error ? error.message : String(error),
    })

    return Response.json({ error: "The run could not be completed." }, { status: 500 })
  }
}
