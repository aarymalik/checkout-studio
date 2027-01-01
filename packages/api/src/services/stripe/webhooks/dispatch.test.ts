import { beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "./event"

/**
 * Giving a recorded event to whatever knows what to do with it.
 *
 * This runs after Stripe has its 200, so there is no request left to fail.
 * What the tests are about is what the row ends up saying: that a handler
 * which threw leaves words somebody can read, and that a type nothing
 * handles is left alone rather than marked done.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

const { markProcessed, markFailed } = vi.hoisted(() => ({
  markProcessed: vi.fn(),
  markFailed: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  webhookEventRepository: { markProcessed, markFailed },
}))

const { dispatch } = await import("./dispatch")

const EVENT: StripeEvent = {
  id: "evt_1",
  type: "account.updated",
  account: "acct_merchant",
  payload: { id: "evt_1" },
  createdAt: new Date("2026-06-15T12:00:00.000Z"),
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("dispatch", () => {
  it("gives the event to the handler for its type", async () => {
    const handler = vi.fn().mockResolvedValue(undefined)

    const outcome = await dispatch(EVENT, { "account.updated": handler }, NOW)

    expect(outcome).toBe("processed")
    expect(handler).toHaveBeenCalledWith(EVENT)
  })

  it("marks the row processed, at the time it finished", async () => {
    await dispatch(EVENT, { "account.updated": vi.fn().mockResolvedValue(undefined) }, NOW)

    expect(markProcessed).toHaveBeenCalledWith("evt_1", NOW)
  })

  it("gives it to the right handler out of several", async () => {
    const wanted = vi.fn().mockResolvedValue(undefined)
    const other = vi.fn().mockResolvedValue(undefined)

    await dispatch(EVENT, { "account.updated": wanted, "charge.refunded": other }, NOW)

    expect(wanted).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
  })

  describe("a type nothing handles", () => {
    it("is left alone", async () => {
      /*
       * Writing `processed` on it would be a lie two later things believe:
       * the retry queue, which would stop looking at it, and the
       * reconciliation job, which counts what we think we have dealt with.
       */
      const outcome = await dispatch({ ...EVENT, type: "invoice.paid" }, {}, NOW)

      expect(outcome).toBe("unhandled")
      expect(markProcessed).not.toHaveBeenCalled()
      expect(markFailed).not.toHaveBeenCalled()
    })

    it("does not find a handler on the prototype", async () => {
      // The type arrives from outside, and a plain object inherits
      // `toString`. An event of type `constructor` must find nothing.
      const outcome = await dispatch({ ...EVENT, type: "constructor" }, {}, NOW)

      expect(outcome).toBe("unhandled")
      expect(markProcessed).not.toHaveBeenCalled()
    })
  })

  describe("a handler that throws", () => {
    it("fails the row rather than the caller", async () => {
      const outcome = await dispatch(
        EVENT,
        { "account.updated": vi.fn().mockRejectedValue(new Error("stripe was unreachable")) },
        NOW,
      )

      expect(outcome).toBe("failed")
      expect(markFailed).toHaveBeenCalledWith("evt_1", "stripe was unreachable")
      expect(markProcessed).not.toHaveBeenCalled()
    })

    it("keeps whatever it threw, even when it was not an error", async () => {
      await dispatch(EVENT, { "account.updated": vi.fn().mockRejectedValue("just a string") }, NOW)

      expect(markFailed).toHaveBeenCalledWith("evt_1", "just a string")
    })
  })

  it("lets a failure to write the row through", async () => {
    // A database that cannot record the outcome is not something to report
    // as a successful dispatch.
    markProcessed.mockRejectedValue(new Error("the database fell over"))

    await expect(
      dispatch(EVENT, { "account.updated": vi.fn().mockResolvedValue(undefined) }, NOW),
    ).rejects.toThrow("the database fell over")
  })
})
