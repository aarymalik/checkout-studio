import { beforeEach, describe, expect, it } from "vitest"

import { webhookEventRepository } from "../../src"
import type { Prisma, ReceivedWebhook, WebhookSource } from "../../src"
import { prisma, truncateAll } from "../helpers"

/**
 * The record that makes a webhook safe to act on twice.
 *
 * Stripe retries, and its retries overlap. What is being tested is mostly
 * that the second delivery of an event changes nothing: not the answer the
 * caller gets, not the row that is already there, and not the count — even
 * when both deliveries are in flight at once.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

function delivery(overrides: Partial<ReceivedWebhook> = {}): ReceivedWebhook {
  return {
    stripeEventId: "evt_1",
    source: "connect",
    stripeAccountId: "acct_merchant",
    type: "payment_intent.succeeded",
    payload: { id: "evt_1", data: { object: { id: "pi_1", amount: 10_000 } } },
    receivedAt: NOW,
    ...overrides,
  }
}

beforeEach(truncateAll)

describe("recording a delivery", () => {
  it("says a new event is new", async () => {
    expect(await webhookEventRepository.record(delivery())).toBe(true)
  })

  it("stores what arrived", async () => {
    await webhookEventRepository.record(delivery())

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({
      stripeEventId: "evt_1",
      source: "connect",
      stripeAccountId: "acct_merchant",
      type: "payment_intent.succeeded",
      receivedAt: NOW,
    })
    expect(row?.payload).toStrictEqual({
      id: "evt_1",
      data: { object: { id: "pi_1", amount: 10_000 } },
    })
  })

  it("starts it unprocessed", async () => {
    // Persisted before processing, so the record exists in the state that
    // says nothing has been done with it yet.
    await webhookEventRepository.record(delivery())

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ status: "received", attempts: 0, processedAt: null })
  })

  it("keeps an event about the platform itself", async () => {
    expect(await webhookEventRepository.record(delivery({ stripeAccountId: null }))).toBe(true)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.stripeAccountId).toBeNull()
  })

  it("keeps which endpoint took it", async () => {
    // Phase 25's billing endpoint writes to the same table, and a delivery
    // that forgot which it came from cannot be routed when it is retried.
    await webhookEventRepository.record(delivery({ source: "billing" }))

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.source).toBe("billing")
  })

  it("records a different event beside it", async () => {
    await webhookEventRepository.record(delivery())

    expect(await webhookEventRepository.record(delivery({ stripeEventId: "evt_2" }))).toBe(true)
    expect(await prisma.webhookEvent.count()).toBe(2)
  })
})

describe("a delivery we already have", () => {
  it("is not new", async () => {
    await webhookEventRepository.record(delivery())

    expect(await webhookEventRepository.record(delivery())).toBe(false)
  })

  it("leaves one row", async () => {
    await webhookEventRepository.record(delivery())
    await webhookEventRepository.record(delivery())

    expect(await prisma.webhookEvent.count()).toBe(1)
  })

  it("does not overwrite the one that is there", async () => {
    // A retry carries the same id and could carry anything else. The record
    // is of the delivery that was acted on, and nothing later may edit it.
    await webhookEventRepository.record(delivery())

    await webhookEventRepository.record(
      delivery({
        type: "payment_intent.payment_failed",
        payload: { id: "evt_1", tampered: true },
        receivedAt: new Date("2026-06-15T13:00:00.000Z"),
      }),
    )

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ type: "payment_intent.succeeded", receivedAt: NOW })
    expect(row?.payload).toStrictEqual({
      id: "evt_1",
      data: { object: { id: "pi_1", amount: 10_000 } },
    })
  })

  it("is a duplicate even when it arrives at the other endpoint", async () => {
    // Stripe's event ids are unique across its whole API, so the uniqueness
    // is on the id alone. An id arriving under both sources is not two
    // events; it is the same one, routed wrongly.
    await webhookEventRepository.record(delivery())

    expect(await webhookEventRepository.record(delivery({ source: "billing" }))).toBe(false)
  })

  it("loses to the first when both arrive at once", async () => {
    // The whole reason the insert is the dedupe. Read-then-write would let
    // both of these see nothing and both go on to make an order.
    const outcomes = await Promise.all([
      webhookEventRepository.record(delivery()),
      webhookEventRepository.record(delivery()),
    ])

    expect(outcomes.filter(Boolean)).toHaveLength(1)
    expect(await prisma.webhookEvent.count()).toBe(1)
  })

  it("lets one of many concurrent deliveries through", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => webhookEventRepository.record(delivery())),
    )

    expect(outcomes.filter(Boolean)).toHaveLength(1)
    expect(await prisma.webhookEvent.count()).toBe(1)
  })
})

describe("a failure that is not a duplicate", () => {
  /*
   * Acknowledging an event we did not persist is how a payment is lost
   * silently: Stripe stops retrying, nothing is stored, and no reconciliation
   * run can tell the difference between that and an event that never came.
   * Only uniqueness means "already have it".
   */

  it("raises a refusal the database spells differently", async () => {
    // Postgres will not hold a NUL inside JSON, and says so as a known
    // request error — the same class a duplicate arrives as, under another
    // code. A catch that read the class alone would call this a duplicate.
    await expect(
      webhookEventRepository.record(delivery({ payload: { note: "a\u0000b" } })),
    ).rejects.toThrow()

    expect(await prisma.webhookEvent.count()).toBe(0)
  })

  it("raises one that is not a request error at all", async () => {
    await expect(
      webhookEventRepository.record(delivery({ receivedAt: new Date("not a date") })),
    ).rejects.toThrow()

    expect(await prisma.webhookEvent.count()).toBe(0)
  })
})

describe("recording what processing did", () => {
  const PROCESSED = new Date("2026-06-15T12:00:03.000Z")

  it("marks an event processed, and counts the attempt", async () => {
    await webhookEventRepository.record(delivery())

    await webhookEventRepository.markProcessed("evt_1", PROCESSED)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({
      status: "processed",
      processedAt: PROCESSED,
      attempts: 1,
      lastError: null,
    })
  })

  it("marks a failure with its reason, and deals with nothing", async () => {
    // `processedAt` says when this event was dealt with. A failure has not
    // dealt with it; the retry that eventually succeeds is what sets it.
    await webhookEventRepository.record(delivery())

    await webhookEventRepository.markFailed("evt_1", "the order could not be created")

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({
      status: "failed",
      processedAt: null,
      attempts: 1,
      lastError: "the order could not be created",
    })
  })

  it("counts every attempt", async () => {
    await webhookEventRepository.record(delivery())

    await webhookEventRepository.markFailed("evt_1", "first")
    await webhookEventRepository.markFailed("evt_1", "second")
    await webhookEventRepository.markProcessed("evt_1", PROCESSED)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.attempts).toBe(3)
  })

  it("forgets the failure a retry recovered from", async () => {
    // A row that succeeded on its second try while still describing the
    // failure of its first reads as though it is broken.
    await webhookEventRepository.record(delivery())
    await webhookEventRepository.markFailed("evt_1", "stripe was unreachable")

    await webhookEventRepository.markProcessed("evt_1", PROCESSED)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.lastError).toBeNull()
  })

  it("says when to try again, a minute after the first failure", async () => {
    const at = new Date("2026-12-26T12:00:00.000Z")

    await webhookEventRepository.record(delivery())
    await webhookEventRepository.markFailed("evt_1", "the database was busy", at)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.nextAttemptAt).toStrictEqual(new Date("2026-12-26T12:01:00.000Z"))
  })

  it("waits longer each time, from when each failure happened", async () => {
    /*
     * The delay is measured from the failure rather than from the delivery,
     * so a retry that fails an hour later does not come back due.
     */
    const first = new Date("2026-12-26T12:00:00.000Z")
    const second = new Date("2026-12-26T13:00:00.000Z")

    await webhookEventRepository.record(delivery())
    await webhookEventRepository.markFailed("evt_1", "one", first)
    await webhookEventRepository.markFailed("evt_1", "two", second)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    // Five minutes, the second entry in the schedule, after the second failure.
    expect(row?.nextAttemptAt).toStrictEqual(new Date("2026-12-26T13:05:00.000Z"))
  })

  it("gives up after the schedule runs out, and says so", async () => {
    /*
     * Eight waits, so nine attempts in all, spanning about forty-six hours —
     * just inside the three days Stripe keeps retrying. `abandoned` is its
     * own status so that nobody has to infer "we have stopped trying" from a
     * null.
     */
    await webhookEventRepository.record(delivery())

    for (const attempt of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await webhookEventRepository.markFailed("evt_1", `attempt ${String(attempt)}`)

      const during = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

      expect(during?.status).toBe("failed")
      expect(during?.nextAttemptAt).not.toBeNull()
    }

    await webhookEventRepository.markFailed("evt_1", "the last one")

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ status: "abandoned", attempts: 9, nextAttemptAt: null })
  })

  it("forgets the due date a retry recovered from", async () => {
    // A due date left on a processed row is work the worker would pick up
    // and do again.
    await webhookEventRepository.record(delivery())
    await webhookEventRepository.markFailed("evt_1", "stripe was unreachable")

    await webhookEventRepository.markProcessed("evt_1", PROCESSED)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.nextAttemptAt).toBeNull()
  })

  it("leaves a delivery nobody has failed with no attempt due", async () => {
    // Null and not due, which is what the worker's query asks about.
    await webhookEventRepository.record(delivery())

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ status: "received", nextAttemptAt: null })
  })

  it("keeps a note of a failure rather than a transcript of it", async () => {
    await webhookEventRepository.record(delivery())

    await webhookEventRepository.markFailed("evt_1", "x".repeat(2000))

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.lastError).toHaveLength(500)
  })

  it("refuses to mark an event nobody recorded", async () => {
    // An event we just processed and can no longer find is not something to
    // carry on from quietly.
    await expect(webhookEventRepository.markProcessed("evt_missing", PROCESSED)).rejects.toThrow()
    await expect(webhookEventRepository.markFailed("evt_missing", "why")).rejects.toThrow()
  })

  it("leaves every other event alone", async () => {
    await webhookEventRepository.record(delivery())
    await webhookEventRepository.record(delivery({ stripeEventId: "evt_2" }))

    await webhookEventRepository.markProcessed("evt_1", PROCESSED)

    const other = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_2" } })

    expect(other).toMatchObject({ status: "received", attempts: 0, processedAt: null })
  })
})

/**
 * Taking a due delivery off the queue.
 *
 * Every row here is written directly rather than through `markFailed`,
 * because what is being tested is the claim's filter and the filter is about
 * exact times. Going through the schedule would make each case depend on
 * whichever backoff entry it happened to land on.
 */

interface Queued {
  id: string
  dueAt: Date
  status: NonNullable<Prisma.WebhookEventCreateInput["status"]>
  source: WebhookSource
  receivedAt: Date
  attempts: number
}

/** A failed delivery, due two minutes ago, from the endpoint the worker drains. */
async function due(overrides: Partial<Queued> = {}): Promise<void> {
  const id = overrides.id ?? "evt_1"

  await prisma.webhookEvent.create({
    data: {
      stripeEventId: id,
      source: overrides.source ?? "connect",
      stripeAccountId: "acct_merchant",
      type: "payment_intent.succeeded",
      payload: { id, data: { object: { id: "pi_1" } } },
      status: overrides.status ?? "failed",
      attempts: overrides.attempts ?? 1,
      receivedAt: overrides.receivedAt ?? new Date(NOW.getTime() - 60_000),
      nextAttemptAt: overrides.dueAt ?? new Date(NOW.getTime() - 120_000),
    },
  })
}

async function storedDueDate(stripeEventId: string): Promise<Date | null> {
  const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId } })

  return row?.nextAttemptAt ?? null
}

describe("stopping without an attempt", () => {
  it("says we have stopped, and why", async () => {
    /*
     * Not a failed attempt: nothing ran. A delivery whose handler went away
     * between the failure and the retry, which `markFailed` would describe
     * as something that threw.
     */
    await due({ attempts: 4 })

    await webhookEventRepository.abandon("evt_1", "nothing handles charge.refunded any more")

    expect(
      await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } }),
    ).toMatchObject({
      status: "abandoned",
      lastError: "nothing handles charge.refunded any more",
    })
  })

  it("takes away the due date, so nothing claims it again", async () => {
    await due()

    await webhookEventRepository.abandon("evt_1", "nothing handles it")

    expect(await storedDueDate("evt_1")).toBeNull()
    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("leaves the attempt count alone", async () => {
    // It counts handlers that ran, and none did. A fifth attempt recorded
    // here would say a handler failed when none existed.
    await due({ attempts: 4 })

    await webhookEventRepository.abandon("evt_1", "nothing handles it")

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ attempts: 4, processedAt: null })
  })

  it("keeps a note rather than a transcript", async () => {
    await due()

    await webhookEventRepository.abandon("evt_1", "x".repeat(2000))

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row?.lastError).toHaveLength(500)
  })

  it("refuses an event nobody recorded", async () => {
    await expect(webhookEventRepository.abandon("evt_missing", "why")).rejects.toThrow()
  })
})

describe("claiming what is due", () => {
  it("hands back the delivery whole enough to dispatch again", async () => {
    await due({ attempts: 3 })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([
      {
        stripeEventId: "evt_1",
        stripeAccountId: "acct_merchant",
        type: "payment_intent.succeeded",
        payload: { id: "evt_1", data: { object: { id: "pi_1" } } },
        attempts: 3,
      },
    ])
  })

  it("leaves one whose time has not come", async () => {
    await due({ dueAt: new Date(NOW.getTime() + 1_000) })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("takes one that has come due exactly now", async () => {
    // The boundary is inclusive, because a schedule computed to the second
    // would otherwise wait a whole extra run on every exact hit.
    await due({ dueAt: NOW })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toHaveLength(1)
  })

  it("leaves a delivery nobody has dispatched yet", async () => {
    /*
     * `received` is a type nothing handles, or one still in flight. Claiming
     * those would re-dispatch live work and rescan the unhandled for ever —
     * which is why they have no due date in the first place, asserted here
     * as well so the status filter is not the only thing standing between
     * them and a retry.
     */
    await due({ status: "received", dueAt: new Date(NOW.getTime() - 120_000) })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("leaves one that has already been processed", async () => {
    await due({ status: "processed" })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("leaves one we have stopped trying", async () => {
    // `abandoned` has had every attempt the schedule allows. A due date left
    // on it must not bring it back.
    await due({ status: "abandoned" })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("leaves another endpoint's deliveries to its own worker", async () => {
    // A billing event dispatched against the Connect handlers comes back
    // unhandled, which leaves the row untouched to be claimed again on every
    // run after this one.
    await due({ source: "billing" })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
    expect(await webhookEventRepository.claimDue("billing", 10, NOW)).toHaveLength(1)
  })

  it("ignores a delivery older than we are willing to retry", async () => {
    // Three days, which is wider than the schedule — so this only ever
    // catches a row being re-claimed without recording any attempt at all.
    await due({ receivedAt: new Date(NOW.getTime() - 73 * 60 * 60 * 1_000) })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("still retries one that arrived inside the window", async () => {
    await due({ receivedAt: new Date(NOW.getTime() - 71 * 60 * 60 * 1_000) })

    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toHaveLength(1)
  })

  it("takes no more than it was asked for", async () => {
    await due({ id: "evt_1" })
    await due({ id: "evt_2" })
    await due({ id: "evt_3" })

    expect(await webhookEventRepository.claimDue("connect", 2, NOW)).toHaveLength(2)
  })

  it("takes the one that has been waiting longest first", async () => {
    /*
     * The stale one arrived later and is still due first — it has fewer
     * recorded attempts, so a shorter wait. That is not a contrivance but
     * the point: ordering by arrival, or by the order the rows happen to sit
     * in, would answer `evt_recent` here, and both of those are what a
     * statement with no `ORDER BY` is free to do.
     */
    await due({
      id: "evt_recent",
      receivedAt: new Date(NOW.getTime() - 3 * 60 * 60 * 1_000),
      dueAt: new Date(NOW.getTime() - 60_000),
    })
    await due({
      id: "evt_stale",
      receivedAt: new Date(NOW.getTime() - 60 * 60 * 1_000),
      dueAt: new Date(NOW.getTime() - 600_000),
    })

    /*
     * Fresh statistics, so which plan Postgres picks does not depend on what
     * the tests above it happened to insert. With stale ones it reaches for
     * the index on arrival time, which here would answer `evt_recent`.
     */
    await prisma.$executeRawUnsafe('ANALYZE "WebhookEvent"')

    const claimed = await webhookEventRepository.claimDue("connect", 1, NOW)

    expect(claimed.map((row) => row.stripeEventId)).toStrictEqual(["evt_stale"])
  })

  it("pushes the due date out, so the next run looks past it", async () => {
    /*
     * The lease. `SKIP LOCKED` only covers the claiming statement, so what
     * keeps a second run off this row for the minutes the handler takes is
     * that the row is no longer due.
     */
    await due()

    await webhookEventRepository.claimDue("connect", 10, NOW)

    expect(await storedDueDate("evt_1")).toStrictEqual(new Date(NOW.getTime() + 300_000))
    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toStrictEqual([])
  })

  it("lets it come back once the lease has run out", async () => {
    // A worker that died mid-handler recorded no outcome, so nothing reset
    // the due date. It expires instead, and the work returns on its own.
    await due()

    await webhookEventRepository.claimDue("connect", 10, NOW)

    const later = new Date(NOW.getTime() + 301_000)

    expect(await webhookEventRepository.claimDue("connect", 10, later)).toHaveLength(1)
  })

  it("leaves the status and the attempt count alone", async () => {
    // Claiming is not an attempt. Only the outcome writes one, which is what
    // keeps `markFailed` the single place the schedule advances.
    await due({ attempts: 2 })

    await webhookEventRepository.claimDue("connect", 10, NOW)

    const row = await prisma.webhookEvent.findUnique({ where: { stripeEventId: "evt_1" } })

    expect(row).toMatchObject({ status: "failed", attempts: 2, processedAt: null })
  })

  it("steps over a delivery another run already holds", async () => {
    /*
     * The whole point of `SKIP LOCKED`. The transaction below holds the row
     * the way a concurrent claim would; a claim that waited for it instead
     * would take the full lease to discover the other run had already done
     * the work.
     *
     * Two due rows, so the claim has somewhere else to go: being handed the
     * next one down is what "skip" means, as against refusing to run.
     */
    await due({ id: "evt_locked", dueAt: new Date(NOW.getTime() - 600_000) })
    await due({ id: "evt_free" })

    const claimed = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "WebhookEvent" WHERE "stripeEventId" = 'evt_locked' FOR UPDATE`

      return webhookEventRepository.claimDue("connect", 10, NOW)
    })

    expect(claimed.map((row) => row.stripeEventId)).toStrictEqual(["evt_free"])

    // And it was only the lock: once released, the skipped row is ordinary
    // work again, with its due date untouched by the run that passed it.
    expect(await storedDueDate("evt_locked")).toStrictEqual(new Date(NOW.getTime() - 600_000))
    expect(await webhookEventRepository.claimDue("connect", 10, NOW)).toHaveLength(1)
  })
})
