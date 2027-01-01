import { after } from "next/server"

import { dispatch, paymentIntentIn, readEvent, verifySignature } from "@checkout-studio/api"
import type { StripeEvent } from "@checkout-studio/api"
import { stripeConnectionRepository, webhookEventRepository } from "@checkout-studio/database"
import { logger, metrics } from "@checkout-studio/observability"

import { getEnv } from "../../../../env"
import { handlersFor } from "./handlers"

/**
 * Where Stripe tells us what actually happened.
 *
 * docs/stripe-integration.md § Verification Pipeline, in its order, because
 * the order is the design:
 *
 * ```
 * read the raw body        the signature is over exact bytes
 * verify the signature     400, and a security log, if it fails
 * check the age            inside the signature check, 5 minutes
 * verify the account       unknown merchant → 200, ignored
 * deduplicate and persist  one insert, because they are the same thing
 * acknowledge              before any processing
 * ```
 *
 * ## Acknowledging comes before the work, and `after` is how
 *
 * "Stripe expects a response within seconds. Doing the work before
 * acknowledging causes Stripe to retry a request that is already
 * succeeding, producing duplicate processing under load — exactly when you
 * least want it." So the handler runs in `after`, which Next runs once the
 * response has gone, and the 200 does not wait for it.
 *
 * What the handler does is not this route's business beyond logging it. A
 * handler that throws leaves the reason on the row for a retry to find; a
 * type nothing handles leaves the row alone, because `received` is what is
 * actually true of it.
 *
 * That is also why nothing here is rate limited. A 429 to Stripe is a
 * retry, and a queue of real payments behind it.
 *
 * ## What each refusal means by its status
 *
 * 400 says "do not send this again, but we noticed". 200 says "we are done
 * with this". The difference matters because a non-2xx makes Stripe retry
 * for three days, and the question is always whether a retry could ever
 * succeed.
 *
 * An unknown account never becomes known, so it is acknowledged. A body we
 * could not parse might become parseable the moment somebody deploys a fix
 * for whatever changed under us, so it is refused, loudly — and acknowledging
 * it would be a lie anyway, because nothing was written down.
 */
export const dynamic = "force-dynamic"

/** The endpoint Stripe sends Connect events to. Billing has its own, in Phase 25. */
const SOURCE = "connect" as const

/** Stripe reads none of these. They are for whoever is reading the logs. */
const SIGNATURE_REFUSALS = {
  malformed: "The stripe-signature header could not be read.",
  stale: "This delivery is older than we accept.",
  mismatch: "This delivery was not signed by Stripe.",
} as const

/**
 * Counts a delivery we did not process, and why.
 *
 * `webhook_rejected_total` in docs/observability.md § Checkout & Payments.
 * Every reason is a branch in this file, which is what keeps the label
 * bounded — nothing outside can invent a value.
 *
 * "Rejected" is read widely here: an unrecognised account is acknowledged
 * with a 200 rather than refused, and it is still counted. An endpoint
 * quietly ignoring every delivery it receives must not look identical to one
 * processing them, and this counter is the only place that difference shows.
 *
 * The signature's three reasons are prefixed. `malformed` means two different
 * things a step apart — a header we could not read, and a body that is not an
 * event — and one label value standing for both would make the security
 * alert on signature failures count scanners sending junk JSON.
 */
function rejected(reason: string): void {
  metrics.increment("webhook_rejected_total", { reason })
}

export async function POST(request: Request): Promise<Response> {
  /*
   * Text, and before anything else touches it. The digest covers the exact
   * bytes, so a body that has been parsed and re-serialized can never
   * verify — which is the one mistake that makes this endpoint look broken
   * while every other part of it is right.
   */
  const body = await request.text()
  const now = new Date()

  const signature = verifySignature({
    payload: body,
    header: request.headers.get("stripe-signature") ?? "",
    secret: getEnv().STRIPE_WEBHOOK_SECRET,
    now,
  })

  if (!signature.ok) {
    /*
     * A mismatch is the one that matters: a well-formed delivery signed by
     * something that is not Stripe is somebody trying it on, and
     * docs/security.md puts webhook signature forgery among the threats
     * this phase answers. Malformed is usually a scanner, and stale is
     * usually a clock.
     */
    logger[signature.reason === "mismatch" ? "error" : "warn"]("webhook.signature_invalid", {
      reason: signature.reason,
      source: SOURCE,
    })

    rejected(`signature_${signature.reason}`)

    return Response.json({ error: SIGNATURE_REFUSALS[signature.reason] }, { status: 400 })
  }

  const read = readEvent(body)

  if (!read.ok) {
    logger.error("webhook.unreadable", { reason: read.reason, source: SOURCE })

    rejected(read.reason)

    return Response.json({ error: "This delivery is not an event we can read." }, { status: 400 })
  }

  const event = read.event
  const detail = { stripeEventId: event.id, type: event.type, source: SOURCE }

  /*
   * An event with no account is one about the platform itself, which this
   * endpoint is not for, and an account nobody has connected is a merchant
   * we will never recognize. Both are acknowledged: a non-2xx would make
   * Stripe retry each of them for three days to reach the same answer.
   */
  const projects =
    event.account === null ? [] : await stripeConnectionRepository.projectsForAccount(event.account)

  if (projects.length === 0) {
    logger.warn("webhook.account_unknown", { ...detail, account: event.account })

    rejected("account_unknown")

    return Response.json({ ignored: "account" })
  }

  /*
   * Counted here rather than on arrival, so the two counters partition the
   * deliveries instead of overlapping: everything above this line was
   * rejected, everything below it was taken. A duplicate counts, because
   * Stripe did deliver it and this measures what the endpoint receives.
   */
  metrics.increment("webhook_received_total", { event_type: event.type })

  /*
   * The highest-value metric in the system, per docs/observability.md: "the
   * delay between Stripe's event timestamp and our processing — it rises
   * before anything else visibly breaks". The alert on it is a p95 above
   * sixty seconds, which is why it is a histogram and not a gauge.
   *
   * Measured from the `now` taken at the top of the handler rather than a
   * fresh reading, because that is the moment the delivery arrived; anything
   * later folds our own verification time into Stripe's.
   *
   * Skipped when Stripe sent no usable stamp. A missing one treated as zero
   * would drag a p95 down, which is to say it would hide the very backlog
   * this exists to see coming.
   */
  if (event.createdAt !== null) {
    metrics.histogram("webhook_lag_ms", now.getTime() - event.createdAt.getTime(), {
      event_type: event.type,
    })
  }

  const fresh = await webhookEventRepository.record({
    stripeEventId: event.id,
    source: SOURCE,
    stripeAccountId: event.account,
    type: event.type,
    payload: event.payload,
    stripePaymentIntentId: paymentIntentIn(event.type, event.payload),
    receivedAt: now,
  })

  if (!fresh) {
    // An ordinary Stripe retry of something we already have. Saying 200
    // without doing anything is the whole of the correct response.
    logger.info("webhook.duplicate", detail)

    return Response.json({ ignored: "duplicate" })
  }

  logger.info("webhook.received", { ...detail, projects: projects.length })

  after(async () => {
    await process(event, detail)
  })

  return Response.json({ received: true })
}

/**
 * Runs after the response, so nothing here can affect what Stripe was told.
 *
 * Which is exactly why it catches everything. An exception thrown out of an
 * `after` callback goes wherever the platform puts those, and a payment that
 * failed to process deserves a line in our own logs rather than somebody
 * else's.
 */
async function process(event: StripeEvent, detail: Record<string, unknown>): Promise<void> {
  const now = new Date()

  try {
    const outcome = await dispatch(event, handlersFor(now), now)

    logger[outcome === "failed" ? "error" : "info"]("webhook.dispatched", { ...detail, outcome })
  } catch (error) {
    logger.error("webhook.dispatch_failed", {
      ...detail,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
