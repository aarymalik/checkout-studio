import { beforeEach, describe, expect, it, vi } from "vitest"

import type { ClaimedWebhook } from "@checkout-studio/database"

/**
 * Draining the deliveries that failed the first time.
 *
 * The claim and the dispatch are each tested where they live, against a real
 * database and a real handler map. What is left to test here is the part in
 * between: that a stored row becomes the event it was, that each outcome is
 * counted as what it is, and that the one outcome which cannot legitimately
 * happen — a claimed delivery nothing handles — is stopped rather than left
 * to come back on every run.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

const { claimDue, markProcessed, markFailed, abandon } = vi.hoisted(() => ({
  claimDue: vi.fn(),
  markProcessed: vi.fn(),
  markFailed: vi.fn(),
  abandon: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  webhookEventRepository: { claimDue, markProcessed, markFailed, abandon },
}))

const { retryFailedWebhooks } = await import("./retry")

function claimed(overrides: Partial<ClaimedWebhook> = {}): ClaimedWebhook {
  return {
    stripeEventId: "evt_1",
    stripeAccountId: "acct_merchant",
    type: "account.updated",
    // `created` as Stripe sent it, because a stored payload has one.
    payload: { id: "evt_1", created: 1_750_000_000, data: { object: { id: "acct_merchant" } } },
    attempts: 2,
    ...overrides,
  }
}

function succeeds() {
  return vi.fn().mockResolvedValue(undefined)
}

beforeEach(() => {
  vi.clearAllMocks()
  claimDue.mockResolvedValue([])
})

describe("draining the backlog", () => {
  it("takes nothing when nothing is due", async () => {
    expect(await retryFailedWebhooks({ source: "connect", handlers: {}, now: NOW })).toStrictEqual({
      processed: 0,
      failed: 0,
      abandoned: 0,
    })
  })

  it("asks for its own endpoint's deliveries, at the run's clock", async () => {
    // The handlers belong to one endpoint, so the backlog must too: an event
    // dispatched against the wrong map comes back unhandled.
    await retryFailedWebhooks({ source: "billing", handlers: {}, now: NOW })

    expect(claimDue).toHaveBeenCalledWith("billing", 20, NOW)
  })

  it("gives the handler the event the row was recorded as", async () => {
    /*
     * A retry hands the handler what the first attempt was handed. The
     * envelope is not re-validated — it was validated on the way in — but the
     * timestamp is read back out of the stored payload, so `createdAt` means
     * the same thing here as on a fresh delivery rather than meaning "we did
     * not keep it".
     */
    claimDue.mockResolvedValue([claimed()])

    const handler = succeeds()

    await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": handler },
      now: NOW,
    })

    expect(handler).toHaveBeenCalledWith({
      id: "evt_1",
      type: "account.updated",
      account: "acct_merchant",
      payload: { id: "evt_1", created: 1_750_000_000, data: { object: { id: "acct_merchant" } } },
      createdAt: new Date(1_750_000_000_000),
    })
  })

  /*
   * A stored payload from before the field existed, or one Stripe sent without
   * a stamp. Null is the honest answer and must not stop the retry: the
   * delivery is a payment notification and the timestamp is a measurement.
   */
  it("retries a stored delivery that has no timestamp in it", async () => {
    claimDue.mockResolvedValue([claimed({ payload: { id: "evt_1" } })])

    const handler = succeeds()

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": handler },
      now: NOW,
    })

    expect(summary.processed).toBe(1)
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ createdAt: null }))
  })

  it("keeps an event about the platform itself accountless", async () => {
    claimDue.mockResolvedValue([claimed({ stripeAccountId: null })])

    const handler = succeeds()

    await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": handler },
      now: NOW,
    })

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ account: null }))
  })

  it("records a retry that worked exactly as a first attempt would", async () => {
    // The same `markProcessed`, so a row that needed two tries is
    // indistinguishable from one that needed none.
    claimDue.mockResolvedValue([claimed()])

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": succeeds() },
      now: NOW,
    })

    expect(summary).toStrictEqual({ processed: 1, failed: 0, abandoned: 0 })
    expect(markProcessed).toHaveBeenCalledWith("evt_1", NOW)
    expect(abandon).not.toHaveBeenCalled()
  })

  it("lets a retry that failed advance the same schedule", async () => {
    claimDue.mockResolvedValue([claimed()])

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: { "account.updated": vi.fn().mockRejectedValue(new Error("stripe is down")) },
      now: NOW,
    })

    expect(summary).toStrictEqual({ processed: 0, failed: 1, abandoned: 0 })
    expect(markFailed).toHaveBeenCalledWith("evt_1", "stripe is down")
  })

  it("stops trying a delivery nothing handles any more", async () => {
    /*
     * A row only reaches `failed` by a handler throwing, so this means the
     * map lost a handler between the failure and now. Left as it is, the
     * delivery is due again on every run for ever.
     */
    claimDue.mockResolvedValue([claimed({ type: "charge.dispute.created" })])

    const summary = await retryFailedWebhooks({ source: "connect", handlers: {}, now: NOW })

    expect(summary).toStrictEqual({ processed: 0, failed: 0, abandoned: 1 })
    expect(abandon).toHaveBeenCalledWith(
      "evt_1",
      "Nothing handles charge.dispute.created any more. It failed when something did.",
    )
    expect(markFailed).not.toHaveBeenCalled()
    expect(markProcessed).not.toHaveBeenCalled()
  })

  it("counts a mixed batch as what each delivery actually did", async () => {
    claimDue.mockResolvedValue([
      claimed({ stripeEventId: "evt_ok" }),
      claimed({ stripeEventId: "evt_bad" }),
      claimed({ stripeEventId: "evt_gone", type: "charge.refunded" }),
      claimed({ stripeEventId: "evt_ok_2" }),
    ])

    const summary = await retryFailedWebhooks({
      source: "connect",
      handlers: {
        "account.updated": vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error("nope"))
          .mockResolvedValueOnce(undefined),
      },
      now: NOW,
    })

    expect(summary).toStrictEqual({ processed: 2, failed: 1, abandoned: 1 })
  })

  it("works through the batch one delivery at a time", async () => {
    /*
     * Each delivery is a Stripe round trip against one merchant's account,
     * and the events for a payment describe a sequence. A handler still
     * running when the next one starts would put our own retries in a race.
     */
    claimDue.mockResolvedValue([
      claimed({ stripeEventId: "evt_1" }),
      claimed({ stripeEventId: "evt_2" }),
    ])

    let running = 0
    let overlapped = false

    await retryFailedWebhooks({
      source: "connect",
      handlers: {
        "account.updated": vi.fn().mockImplementation(async () => {
          running += 1
          if (running > 1) overlapped = true
          await Promise.resolve()
          running -= 1
        }),
      },
      now: NOW,
    })

    expect(overlapped).toBe(false)
  })

  it("stops the run when the outcome cannot be recorded", async () => {
    /*
     * Not a problem with the row: a database that cannot take this write
     * will not take the next one either. The deliveries already claimed come
     * back when their leases expire, which is what the lease is for.
     */
    claimDue.mockResolvedValue([
      claimed({ stripeEventId: "evt_1" }),
      claimed({ stripeEventId: "evt_2" }),
    ])
    markProcessed.mockRejectedValueOnce(new Error("the database is gone"))

    const handler = succeeds()

    await expect(
      retryFailedWebhooks({
        source: "connect",
        handlers: { "account.updated": handler },
        now: NOW,
      }),
    ).rejects.toThrow("the database is gone")

    expect(handler).toHaveBeenCalledTimes(1)
  })
})
