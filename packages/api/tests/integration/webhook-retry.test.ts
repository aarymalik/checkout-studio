import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@checkout-studio/database"

import { retryFailedWebhooks } from "../../src/services/stripe/webhooks/retry"

/**
 * A failed delivery going all the way round again.
 *
 * Against a real database, because the seam this covers is the one neither
 * side can test alone: that what `claimDue` hands back is enough to rebuild
 * the event, that a handler given it can run, and that the outcome lands
 * back on the same row. Everything either side of that — which rows are due,
 * what each outcome writes — is tested where it lives.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

interface Queued {
  id: string
  type: string
  status: "failed" | "received"
  dueAt: Date
  attempts: number
}

async function failedDelivery(overrides: Partial<Queued> = {}): Promise<void> {
  const id = overrides.id ?? "evt_1"

  await prisma.webhookEvent.create({
    data: {
      stripeEventId: id,
      source: "connect",
      stripeAccountId: "acct_merchant",
      type: overrides.type ?? "account.updated",
      payload: {
        id,
        object: "event",
        created: 1_750_000_000,
        data: { object: { id: "acct_merchant" } },
      },
      status: overrides.status ?? "failed",
      attempts: overrides.attempts ?? 1,
      lastError: "stripe was unreachable",
      receivedAt: new Date(NOW.getTime() - 120_000),
      nextAttemptAt: overrides.dueAt ?? new Date(NOW.getTime() - 60_000),
    },
  })
}

function row(stripeEventId: string) {
  return prisma.webhookEvent.findUnique({ where: { stripeEventId } })
}

beforeEach(async () => {
  await prisma.webhookEvent.deleteMany()
})

afterEach(async () => {
  await prisma.webhookEvent.deleteMany()
})

describe("retrying a failed delivery", () => {
  it("hands the handler the event that was stored, and clears the row", async () => {
    await failedDelivery({ attempts: 3 })

    const handler = vi.fn().mockResolvedValue(undefined)

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": handler },
      now: NOW,
    })

    expect(summary).toStrictEqual({ processed: 1, failed: 0, abandoned: 0 })
    expect(handler).toHaveBeenCalledWith({
      id: "evt_1",
      type: "account.updated",
      account: "acct_merchant",
      payload: {
        id: "evt_1",
        object: "event",
        created: 1_750_000_000,
        data: { object: { id: "acct_merchant" } },
      },
      // Read back out of the stored payload, so it means the same thing here
      // as on a fresh delivery rather than meaning "we did not keep it".
      createdAt: new Date(1_750_000_000_000),
    })

    // Indistinguishable from a delivery that worked first time, except for
    // the count of how many tries it took.
    expect(await row("evt_1")).toMatchObject({
      status: "processed",
      processedAt: NOW,
      attempts: 4,
      lastError: null,
      nextAttemptAt: null,
    })
  })

  it("puts a retry that failed again back on the schedule", async () => {
    await failedDelivery({ attempts: 1 })

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": vi.fn().mockRejectedValue(new Error("still unreachable")) },
      now: NOW,
    })

    expect(summary).toStrictEqual({ processed: 0, failed: 1, abandoned: 0 })

    const after = await row("evt_1")

    expect(after).toMatchObject({
      status: "failed",
      attempts: 2,
      lastError: "still unreachable",
      processedAt: null,
    })

    /*
     * Due again, on the schedule's second wait of five minutes rather than on
     * the lease the claim wrote. Measured against the real clock, because
     * `markFailed` stamps the failure when it happens rather than from the
     * run's `now` — on both live paths those are the same moment, and only a
     * fixture with a date in it can tell them apart.
     */
    const dueIn = (after?.nextAttemptAt?.getTime() ?? 0) - Date.now()

    expect(dueIn).toBeGreaterThan(4 * 60_000)
    expect(dueIn).toBeLessThanOrEqual(5 * 60_000)
  })

  it("leaves nothing behind for the next run to claim again", async () => {
    // Whatever the outcome, a second run finds the queue empty. A row that
    // came back due would be re-dispatched every five minutes for ever.
    await failedDelivery({ id: "evt_ok" })
    await failedDelivery({ id: "evt_gone", type: "charge.refunded" })

    await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": vi.fn().mockResolvedValue(undefined) },
      now: NOW,
    })

    expect(await row("evt_gone")).toMatchObject({ status: "abandoned", nextAttemptAt: null })
    expect(
      await retryFailedWebhooks({
        source: "connect",
        handlers: { "account.updated": vi.fn().mockResolvedValue(undefined) },
        now: NOW,
      }),
    ).toStrictEqual({ processed: 0, failed: 0, abandoned: 0 })
  })

  it("does not touch a delivery nobody has dispatched yet", async () => {
    // `received` is a type nothing handles, or one still in flight. Both are
    // outside what a retry is for.
    await failedDelivery({ status: "received", dueAt: new Date(NOW.getTime() - 60_000) })

    const handler = vi.fn().mockResolvedValue(undefined)

    expect(
      await retryFailedWebhooks({
        source: "connect",
        handlers: { "account.updated": handler },
        now: NOW,
      }),
    ).toStrictEqual({ processed: 0, failed: 0, abandoned: 0 })
    expect(handler).not.toHaveBeenCalled()
    expect(await row("evt_1")).toMatchObject({ status: "received", attempts: 1 })
  })
})
