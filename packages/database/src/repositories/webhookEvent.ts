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
  /**
   * The payment this delivery is about, or null.
   *
   * Passed in rather than read out of `payload` here. Which field holds the
   * intent depends on the event type, and that is Stripe's shape — knowledge
   * that lives in `packages/api`, two layers above this one. `paymentIntentIn`
   * is the function; this column is only the storage.
   *
   * Null for everything but a `payment_intent.*` delivery, on purpose. See the
   * migration.
   */
  stripePaymentIntentId: string | null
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

/**
 * How long a claim holds a delivery before it is due again.
 *
 * `SKIP LOCKED` keeps two overlapping runs off the same row only while the
 * claiming statement is open, which is microseconds. The lease is what keeps
 * them off it for the minutes the handler then takes: claiming pushes
 * `nextAttemptAt` this far forward, so the delivery stops being due and the
 * next run looks past it.
 *
 * A worker that dies mid-handler therefore gets its work back rather than
 * stranding it — the lease expires and the row is due again, with no
 * separate "claimed" state to clean up and nothing to sweep. Which is why
 * the lease is generous: five minutes is far longer than a handler that
 * retrieves one object from Stripe and writes a few rows, and the cost of
 * overshooting is a recovery that waits, where the cost of undershooting is
 * two workers running the same handler at once.
 *
 * Nothing needs to clear it. A failure recomputes `nextAttemptAt` from the
 * schedule and a success nulls it, so the lease only ever survives an
 * attempt that recorded no outcome at all.
 */
const LEASE_SECONDS = 300

/**
 * How long after it arrived a delivery stops being claimed at all.
 *
 * The schedule above spans about forty-six hours, so this window never cuts
 * a scheduled attempt short — three days is Stripe's own retry window and
 * comfortably wider than ours.
 *
 * What it does stop is the one failure mode the lease cannot: a handler that
 * kills the process rather than throwing — an allocation it cannot make, a
 * deploy timed badly — records no attempt, so `attempts` never rises, so the
 * row never reaches `abandoned` and would be claimed again every five
 * minutes for ever. Bounding on age rather than on the counter is the only
 * bound available when the counter is what is not being written.
 */
const RETRY_WINDOW_HOURS = 72

/**
 * A delivery taken off the queue, as the worker needs to re-dispatch it.
 *
 * No `source`: the caller asked for one, and every row is from it by
 * construction. `attempts` is how many have been *recorded* — the one about
 * to happen is not among them, and a crashed attempt never joins them.
 *
 * `payload` is asserted to be an object rather than checked. The column is
 * written only by `record`, from an envelope a schema has already parsed as
 * one, so a row here that is not an object is a database somebody else has
 * been writing to.
 */
export interface ClaimedWebhook {
  stripeEventId: string
  /** The merchant it happened to, or null for an event about the platform. */
  stripeAccountId: string | null
  type: string
  payload: Record<string, unknown>
  attempts: number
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
          stripePaymentIntentId: event.stripePaymentIntentId,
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

  /**
   * Stops trying a delivery, for a reason that is not a failed attempt.
   *
   * `markFailed` is how the schedule normally runs out, and it is the right
   * answer whenever a handler ran and threw. This is for the case where no
   * handler ran at all and none is going to — a claimed delivery whose type
   * nothing handles any more, because a deploy removed the handler between
   * the failure and the retry.
   *
   * Left alone, such a row keeps its `failed` status and a due date that
   * expires, so every run after it claims the same delivery and gets the
   * same nowhere. Advancing the schedule instead would get there eventually,
   * but it would take another forty-six hours and would write a `lastError`
   * describing an attempt that never happened.
   *
   * `attempts` is untouched, for the same reason claiming does not touch it:
   * nothing was attempted. The count stays the number of handlers that
   * actually ran.
   */
  async abandon(stripeEventId: string, reason: string): Promise<void> {
    await prisma.webhookEvent.update({
      where: { stripeEventId },
      data: {
        status: "abandoned",
        lastError: reason.slice(0, REASON_LIMIT),
        nextAttemptAt: null,
      },
    })
  },

  /**
   * Takes up to `limit` deliveries that are due to be tried again.
   *
   * stripe-integration.md § Retry & Backlog wants our own failures retried
   * independently of Stripe's retries. This is the queue end of that: the
   * table is already the durable record, so what a retry needed was never a
   * queue but a way to take a row off this one without anybody else taking
   * it too.
   *
   * ## One statement, because two would race
   *
   * Selecting what is due and then marking it taken, as two statements, is
   * the same gap `record` closes with a unique index: two runs read the same
   * due rows before either writes, and both dispatch them. `FOR UPDATE SKIP
   * LOCKED` closes it the other way round — the second run does not wait for
   * the first and does not see its rows, it is simply handed the next ones
   * down. That is what makes running two workers, or one worker whose last
   * run overran, safe rather than merely unlikely.
   *
   * Raw SQL because there is no other way to say it: Prisma can express the
   * filter and the update, but not that a locked row should be stepped over
   * instead of waited for, and waiting is the failure here, not an
   * inefficiency. Two workers blocking on the same row would each take the
   * full lease to discover the other had already done the work.
   *
   * ## What is deliberately not claimed
   *
   * `received`, which is a delivery nothing has dispatched yet. Retrying
   * those indiscriminately would re-dispatch events currently in flight and
   * rescan, for ever, every event of a type we do not handle — `dispatch`
   * leaves those at `received` precisely because that is what is true of
   * them. Recovering a row whose process died before it either succeeded or
   * failed is a real gap, and its own piece of work.
   *
   * `abandoned`, which has had every attempt the schedule allows, and
   * `processed`, which is done. Both are excluded by the status alone, so
   * neither depends on the due date having been cleared.
   *
   * Another endpoint's rows. The caller passes the handler map, and a
   * billing event dispatched against the Connect handlers would come back
   * "unhandled" — leaving the row exactly as it was, to be claimed again on
   * the next run and every run after it. Claiming per source keeps the queue
   * and the handlers that drain it agreed about what they are for.
   *
   * ## Order
   *
   * Oldest due first, so a backlog drains in the order it built up rather
   * than starving whatever has been waiting longest. That chooses which rows
   * are taken; the order they come back in is not promised, because an
   * `UPDATE … RETURNING` makes no such promise and nothing here needs one.
   */
  async claimDue(
    source: WebhookSource,
    limit: number,
    now = new Date(),
  ): Promise<ClaimedWebhook[]> {
    const lease = new Date(now.getTime() + LEASE_SECONDS * 1_000)
    const arrivedAfter = new Date(now.getTime() - RETRY_WINDOW_HOURS * 60 * 60 * 1_000)

    /*
     * The cast on `source` is not decoration: it arrives as a bound
     * parameter, which Postgres types as text, and there is no comparison
     * between text and an enum. The status literal needs none — it is in the
     * statement itself, so the column's own type resolves it.
     */
    return prisma.$queryRaw<ClaimedWebhook[]>`
      WITH due AS (
        SELECT id
        FROM "WebhookEvent"
        WHERE status = 'failed'
          AND source = ${source}::"WebhookSource"
          AND "nextAttemptAt" <= ${now}
          AND "receivedAt" > ${arrivedAfter}
        ORDER BY "nextAttemptAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "WebhookEvent" AS claimed
      SET "nextAttemptAt" = ${lease}
      FROM due
      WHERE claimed.id = due.id
      RETURNING claimed."stripeEventId", claimed."stripeAccountId", claimed.type, claimed.payload, claimed.attempts
    `
  },

  /**
   * Which of these payments still have a delivery coming.
   *
   * The question § Reconciliation cannot answer from the listings. A succeeded
   * charge with no order of ours is either a payment we have lost or a payment
   * whose `payment_intent.succeeded` is still being retried, and those are the
   * same observation until something asks this.
   *
   * ## What counts as still coming
   *
   * `received` and `failed`, within the retry window. A `failed` row has a
   * next attempt due; a `received` row either is being handled right now or
   * was stranded by a process that died mid-handler, and the second of those
   * is a known gap in the retry worker rather than something to decide here.
   *
   * `processed` does not count: the delivery was handled, so if there is no
   * order it is not because one is on its way. `abandoned` does not count
   * either, and that is the important one — it has had every attempt the
   * schedule allows, so an order will never be written and the charge behind
   * it is exactly the orphan the spec pages for.
   *
   * Past the window nothing is claimed any more, so a row older than that is
   * not coming however it is marked. The bound is `claimDue`'s own, for the
   * same reason: a delivery this says is in flight and the retry worker will
   * not pick up would hide an orphan charge for good.
   */
  async findArrivingPayments(
    stripePaymentIntentIds: readonly string[],
    now = new Date(),
  ): Promise<string[]> {
    /*
     * Not for correctness — `in: []` matches nothing and would answer the same.
     * It is one saved round trip per account whose charges all matched, which
     * is every account on a healthy day.
     */
    if (stripePaymentIntentIds.length === 0) return []

    const arrivedAfter = new Date(now.getTime() - RETRY_WINDOW_HOURS * 60 * 60 * 1_000)

    const rows = await prisma.webhookEvent.findMany({
      where: {
        stripePaymentIntentId: { in: [...stripePaymentIntentIds] },
        status: { in: ["received", "failed"] },
        receivedAt: { gt: arrivedAfter },
      },
      select: { stripePaymentIntentId: true },
    })

    /*
     * The answer is which of the payments asked about were found, rather than
     * whatever came back. The column is nullable and these rows' values are
     * not, since the filter above requires each to be one of the ids given —
     * so answering the question as it was asked avoids a null case that cannot
     * arise, rather than handling one that never happens.
     *
     * A consequence worth knowing before anyone tidies the query: this makes
     * the `stripePaymentIntentId` filter above redundant for correctness. The
     * same ids come back without it, because this line narrows to them anyway.
     * It is there so the database returns a handful of rows instead of every
     * unfinished delivery in the window, and it is the whole reason
     * `WebhookEvent_paymentIntent_pending_idx` exists. Removing it would be
     * silent and would get slower with the table forever.
     */
    const found = new Set(rows.map((row) => row.stripePaymentIntentId))

    return stripePaymentIntentIds.filter((id) => found.has(id))
  },
}
