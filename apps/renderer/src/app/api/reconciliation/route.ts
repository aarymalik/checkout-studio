import { secretsMatch, sweepAccounts } from "@checkout-studio/api"
import { logger } from "@checkout-studio/observability"

import { getEnv } from "../../../env"

/**
 * Where the scheduler asks us to check that Stripe and our records agree.
 *
 * docs/stripe-integration.md § Reconciliation: "Hourly job / For each
 * connected account with activity in the window". Every part of that is built
 * — the two listings, the comparison, the attribution, the in-flight check and
 * the report. This is the thing that calls it, and as with the retry endpoint
 * it is the smallest part.
 *
 * ## Not under `/api/webhooks/stripe`
 *
 * The retry endpoint lives there because it is the same work the delivery
 * endpoint does, through the same handler map. This is not that. Nothing here
 * handles an event, nothing Stripe sends arrives here, and the only thing the
 * two share is a scheduler and a bearer token. Filing it under `webhooks`
 * would say it was a webhook.
 *
 * ## The same secret as the retry endpoint
 *
 * `WEBHOOK_RETRY_SECRET`, deliberately reused rather than joined by a second
 * one. Both endpoints are the same actor — our own scheduler — reaching the
 * same deployment, and a second secret would double what has to be rotated
 * and stored to separate two callers that are one caller. It is compared in
 * constant time, because a `===` returns as soon as two bytes differ and that
 * is the secret, given enough attempts.
 *
 * What is behind it is worth guarding even though it only reads: an
 * unauthenticated caller could spend the platform's Stripe rate limit at a
 * moment of their choosing, and do it on every merchant's account at once.
 *
 * ## It waits
 *
 * Like the retry endpoint and unlike the delivery endpoint. A scheduler has no
 * deadline to protect, and the summary is the only way anything learns that a
 * run left accounts unreached or that an account could not be checked. A 200
 * sent before the work would make both invisible.
 *
 * Two runs overlapping is safe. Reconciling is a read that ends in a new row,
 * so the worst a second run does is observe the same window twice, which the
 * report treats as two observations rather than a conflict.
 */

/**
 * Long enough for a full sweep of twenty-five accounts.
 *
 * Each is a Stripe listing, a database read, and up to the attribution
 * ceiling in further round trips, all worked one account at a time so the
 * rate limit is not spent at once. The platform default of ten seconds would
 * cut a sweep to two or three accounts.
 *
 * This is the ceiling rather than the budget: `ACCOUNTS_PER_RUN` is set below
 * what fits here, so a sweep stops because it has finished its allowance and
 * not because it was killed with accounts half checked.
 */
export const maxDuration = 300

export async function POST(request: Request): Promise<Response> {
  const offered = request.headers.get("authorization") ?? ""

  if (!secretsMatch(offered, `Bearer ${getEnv().WEBHOOK_RETRY_SECRET}`)) {
    /*
     * Warned rather than raised, as on the retry endpoint: the likeliest cause
     * is a rotation that landed on one side only, and this is a public URL
     * that things crawling the internet will knock on. The value offered is
     * never logged — a near miss written down is a secret written down.
     */
    logger.warn("reconciliation.refused")

    return Response.json({ error: "This endpoint is not open." }, { status: 401 })
  }

  try {
    const summary = await sweepAccounts({
      secretKey: getEnv().STRIPE_SECRET_KEY,
      now: new Date(),
    })

    return Response.json({
      ...summary,
      windowStart: summary.windowStart.toISOString(),
      windowEnd: summary.windowEnd.toISOString(),
    })
  } catch (error) {
    /*
     * An account that could not be checked is a row rather than an exception,
     * so reaching here means something further out — the database refusing to
     * write a report, or the list of accounts being unreadable. A 500 is the
     * right answer: the scheduler should see it, and the next run picks up the
     * same accounts, since a run that wrote nothing left nothing to say any of
     * them were reconciled.
     */
    logger.error("reconciliation.failed", {
      message: error instanceof Error ? error.message : String(error),
    })

    return Response.json({ error: "The sweep could not be completed." }, { status: 500 })
  }
}
