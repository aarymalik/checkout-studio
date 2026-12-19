import "server-only"

import { Prisma, prisma } from "../client"

/**
 * Every verified Stripe event, written down before anything acts on it.
 *
 * Steps 5 and 6 of docs/stripe-integration.md § Verification Pipeline —
 * "event.id seen before? → 200, no-op" and "Persist the event BEFORE
 * processing" — are one operation here rather than two, because separating
 * them is what creates the bug they exist to prevent.
 *
 * ## Deduplicating is the insert
 *
 * A read that asks whether an id has been seen, followed by a write that
 * records it, is two statements with a gap in the middle. Stripe retries,
 * and its retries overlap: two deliveries of the same event can both read
 * "not seen" before either writes, and both go on to make an order. The
 * unique index on `stripeEventId` closes the gap, because the database
 * decides, once, under contention. The second insert loses and is told so.
 *
 * ## Permanent, not a cache
 *
 * docs/security.md asks for "timestamp tolerance of 5 minutes plus permanent
 * event-id deduplication", and the two are different defences. The timestamp
 * stops a delivery being replayed from outside. This stops the same event
 * being processed twice from inside — by Stripe's own retries, by a
 * reconciliation job, by a redeploy mid-handler — and those can arrive days
 * apart, which is longer than any cache we would keep.
 *
 * The spec also puts a 24-hour copy in Redis in front of this. That is a
 * saving on database round trips, not a second answer, and it belongs with
 * the route rather than here: a cache that disagrees with this table must
 * lose, so this table has to be able to answer alone.
 *
 * ## Not tenant-scoped
 *
 * Stripe is the caller, and it has no account here. Connect events for every
 * merchant arrive at one platform-level endpoint and carry the account they
 * belong to; mapping that to a project is the step above this one.
 */

/** Which endpoint took the delivery. `billing` is ours, and is Phase 25. */
export type WebhookSource = "connect" | "billing"

export interface ReceivedWebhook {
  /** Stripe's `evt_…`. The unique key, and the whole of the dedupe. */
  stripeEventId: string
  source: WebhookSource
  /** The connected account it happened to, or null for the platform's own. */
  stripeAccountId: string | null
  type: string
  /** The body as it arrived, parsed and whole. */
  payload: Record<string, unknown>
  receivedAt: Date
}

/**
 * How much of a failure is kept.
 *
 * `lastError` is a note for whoever is reading the row, not data anything
 * branches on. A handler that threw with a stack attached would otherwise
 * write kilobytes into a table that is never pruned.
 */
const REASON_LIMIT = 500

export const webhookEventRepository = {
  /**
   * Writes a delivery down, unless it is one we already have.
   *
   * True when the row was created and the caller should go on to process it.
   * False when this event id was already present, which is an ordinary
   * Stripe retry and means the caller should acknowledge and do nothing
   * else.
   *
   * Only a uniqueness violation is swallowed. Any other failure is a
   * database that could not take the record, and acknowledging an event we
   * did not persist is how a payment is lost silently — the caller has to
   * see that and let Stripe retry.
   */
  async record(event: ReceivedWebhook): Promise<boolean> {
    try {
      await prisma.webhookEvent.create({
        data: {
          stripeEventId: event.stripeEventId,
          source: event.source,
          stripeAccountId: event.stripeAccountId,
          type: event.type,
          payload: event.payload as object,
          receivedAt: event.receivedAt,
        },
        select: { id: true },
      })

      return true
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false
      }

      throw error
    }
  },

  /**
   * Records that an event was processed.
   *
   * `attempts` counts attempts, and a success is one of them, so the first
   * time through leaves a 1. `lastError` is cleared, because a row that
   * succeeded on its second try describing the failure of its first reads
   * as though it is still broken.
   *
   * Throws if the row is gone. An event we just processed and can no longer
   * find is not something to carry on from quietly.
   */
  async markProcessed(stripeEventId: string, now: Date): Promise<void> {
    await prisma.webhookEvent.update({
      where: { stripeEventId },
      data: {
        status: "processed",
        processedAt: now,
        lastError: null,
        attempts: { increment: 1 },
      },
    })
  },

  /**
   * Records that processing failed, and why.
   *
   * `processedAt` stays null. It says when this event was dealt with, and a
   * failure has not dealt with it — the retry that eventually succeeds is
   * what sets it.
   *
   * Nothing here increments on a crash, deliberately. A process that dies
   * mid-handler leaves the row `received` with its attempts unchanged, which
   * a retry reads as "never processed" and tries again. That is the right
   * answer: what makes a second attempt safe is idempotent order creation,
   * not a counter written before the work.
   */
  async markFailed(stripeEventId: string, reason: string): Promise<void> {
    await prisma.webhookEvent.update({
      where: { stripeEventId },
      data: {
        status: "failed",
        lastError: reason.slice(0, REASON_LIMIT),
        attempts: { increment: 1 },
      },
    })
  },
}
