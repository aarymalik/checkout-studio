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

/**
 * How long to wait before each retry, in seconds.
 *
 * stripe-integration.md § Retry & Backlog wants our failures retried
 * "independently, so a transient database error does not depend on Stripe
 * retrying". The first two entries are for exactly that: a deadlock or a
 * dropped connection is usually over in a minute. The tail is for the
 * failures that are not transient at all — a merchant's Stripe account
 * refusing a read, a bug shipped at five o'clock — where trying every minute
 * for a day only fills the log.
 *
 * Eight waits, so nine attempts in all — the first, then eight retries —
 * spanning about forty-six hours. That sits just inside the three days Stripe
 * keeps retrying. Overrunning it would leave us trying alone, after the
 * delivery Stripe gave up on, which is the window where nobody is watching.
 */
const BACKOFF_SECONDS = [60, 300, 900, 3_600, 10_800, 21_600, 43_200, 86_400] as const

/**
 * When the nth failure should be tried again, or null if it should not.
 *
 * `attempts` is the count *after* this failure, so the first failure asks for
 * entry zero. Past the end of the schedule there is no next attempt, and the
 * caller writes `abandoned` instead.
 */
function nextAttempt(attempts: number, now: Date): Date | null {
  const wait = BACKOFF_SECONDS[attempts - 1]

  return wait === undefined ? null : new Date(now.getTime() + wait * 1_000)
}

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
   * as though it is still broken. `nextAttemptAt` goes for the same reason
   * and one more: a due date left on a processed row is work the retry
   * worker would pick up and do again.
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
        nextAttemptAt: null,
        attempts: { increment: 1 },
      },
    })
  },

  /**
   * Records that processing failed, why, and when to try again.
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
   *
   * ## The schedule is decided here
   *
   * Two statements rather than one, because the delay depends on how many
   * attempts there have now been and only the database knows that. The read
   * is of the row we are about to write, inside the same transaction, so
   * nothing can slip between them — and a second process failing the same
   * event waits for the lock rather than reading a stale count.
   *
   * Running out of schedule writes `abandoned` with no next attempt. That is
   * a status of its own so that whoever is reading this table does not have
   * to infer "we have stopped trying" from a null, and so a count of them is
   * an alert rather than a query nobody thought to write.
   */
  async markFailed(stripeEventId: string, reason: string, now = new Date()): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const row = await tx.webhookEvent.update({
        where: { stripeEventId },
        data: {
          lastError: reason.slice(0, REASON_LIMIT),
          attempts: { increment: 1 },
        },
        select: { attempts: true },
      })

      const due = nextAttempt(row.attempts, now)

      await tx.webhookEvent.update({
        where: { stripeEventId },
        data: {
          status: due === null ? "abandoned" : "failed",
          nextAttemptAt: due,
        },
      })
    })
  },
}
