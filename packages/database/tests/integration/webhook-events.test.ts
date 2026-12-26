import { beforeEach, describe, expect, it } from "vitest"

import { webhookEventRepository } from "../../src"
import type { ReceivedWebhook } from "../../src"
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
