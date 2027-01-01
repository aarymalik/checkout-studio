import { webhookEventRepository } from "@checkout-studio/database"
import type { WebhookSource } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

import { dispatch } from "./dispatch"
import type { WebhookHandlers } from "./dispatch"
import { createdAtIn } from "./event"
import type { StripeEvent } from "./event"

/**
 * Draining the deliveries that failed the first time.
 *
 * docs/stripe-integration.md § Retry & Backlog asks for our own processing
 * failures to be "retried independently, so a transient database error does
 * not depend on Stripe retrying". The queue and the schedule are already in
 * the table; this is the part that acts on them.
 *
 * ## A retry takes the same path the delivery did
 *
 * `dispatch`, with the same handler map, which is what makes this a retry
 * rather than a second implementation of processing. The outcome is written
 * by the same `markProcessed` and `markFailed`, so a retry that succeeds
 * leaves a row indistinguishable from one that worked first time, and a
 * retry that fails advances the same schedule. Nothing here knows what a
 * payment intent is.
 *
 * The claimed row carries everything `StripeEvent` needs, because the four
 * fields it has are the four fields that were stored. There is no second
 * parse: the payload was validated against the envelope schema on the way
 * in, and what each handler does with the resource inside it is the
 * handler's business, exactly as on the first attempt.
 *
 * ## One at a time
 *
 * Each delivery is at least one Stripe round trip, usually against a single
 * merchant's account, and the events for one payment describe a sequence of
 * states. Running a batch concurrently would put our own retries in a race
 * with each other for no gain — the work is waiting on Stripe, not on us,
 * and a backlog that drains slightly slower is a better failure than one
 * that drains out of order.
 *
 * ## A database failure ends the run
 *
 * `dispatch` catches what a handler throws. What it does not catch is a
 * failure to record the outcome, and that is not a problem with the row —
 * it is a database that cannot take writes, where the next delivery in the
 * batch will fare no better. The error propagates, the run stops, and the
 * deliveries already claimed come back when their leases expire. Which is
 * why the lease exists.
 */

/**
 * How many deliveries one run takes.
 *
 * A module constant rather than an argument because the number follows from
 * what the work costs, which is this file's business: each delivery is a
 * Stripe round trip and a handler, so twenty is a few seconds of real time,
 * comfortably inside anything that would invoke this, and enough to drain a
 * burst of failures within a couple of runs.
 */
const BATCH = 20

export interface RetryRun {
  /** Which endpoint's backlog to drain. The handlers must be its handlers. */
  source: WebhookSource
  /** The same map the live route dispatches with. */
  handlers: WebhookHandlers
  /** One clock for the whole run, as the live path has one per delivery. */
  now: Date
}

/**
 * What a run did.
 *
 * No total: the three add up to it, and a caller that wants one can add
 * them. `abandoned` is the number worth watching — it should be zero, and a
 * run that reports otherwise is telling you a handler went missing.
 */
export interface RetrySummary {
  processed: number
  failed: number
  abandoned: number
}

export async function retryFailedWebhooks(run: RetryRun): Promise<RetrySummary> {
  const claimed = await webhookEventRepository.claimDue(run.source, BATCH, run.now)
  const summary: RetrySummary = { processed: 0, failed: 0, abandoned: 0 }

  for (const delivery of claimed) {
    const event: StripeEvent = {
      id: delivery.stripeEventId,
      type: delivery.type,
      account: delivery.stripeAccountId,
      payload: delivery.payload,
      createdAt: createdAtIn(delivery.payload),
    }

    const outcome = await dispatch(event, run.handlers, run.now)

    /*
     * `unhandled` is a contradiction here, and the only outcome this has to
     * decide anything about. A row only reaches `failed` by a handler
     * throwing, so a claimed delivery whose type nothing handles means the
     * map lost that handler between the failure and now. `dispatch` leaves
     * such a row untouched — correct on the live path, where `received` is
     * what is true of it — but here it would leave the delivery due again on
     * every run for ever.
     */
    if (outcome === "unhandled") {
      await webhookEventRepository.abandon(
        event.id,
        `Nothing handles ${event.type} any more. It failed when something did.`,
      )

      summary.abandoned += 1
    } else {
      summary[outcome] += 1
    }

    logger[outcome === "processed" ? "info" : "error"]("webhook.retried", {
      stripeEventId: event.id,
      type: event.type,
      source: run.source,
      // Before this one. A retry that is the ninth attempt reads as 8 here,
      // which is also how close it is to being abandoned.
      previousAttempts: delivery.attempts,
      outcome,
    })
  }

  return summary
}
