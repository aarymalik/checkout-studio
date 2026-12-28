import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Api from "@checkout-studio/api"

/**
 * Where our own scheduler asks us to try the failures again.
 *
 * The drain is tested where it lives, against a real database. What is left
 * here is the gate and what the caller is told: that nothing happens without
 * the secret, that the run's result comes back rather than a bare 200, and
 * that a run which could not finish answers with a status the scheduler will
 * notice.
 */

const SECRET = "test-webhook-retry-secret-at-least-32-bytes"

const { retryFailedWebhooks, handlersFor } = vi.hoisted(() => ({
  retryFailedWebhooks: vi.fn(),
  handlersFor: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  // `secretsMatch` is the gate, so it is the real one. Mocking it would leave
  // these tests passing against a route that compared nothing.
  const actual = await importOriginal<typeof Api>()

  return { secretsMatch: actual.secretsMatch, retryFailedWebhooks }
})

vi.mock("../handlers", () => ({ handlersFor }))

const { POST } = await import("./route")

function ask(authorization?: string): Request {
  return new Request("https://checkout.example.test/api/webhooks/stripe/retry", {
    method: "POST",
    ...(authorization === undefined ? {} : { headers: { authorization } }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  retryFailedWebhooks.mockResolvedValue({ processed: 0, failed: 0, abandoned: 0 })
  handlersFor.mockReturnValue({})
})

describe("the retry endpoint", () => {
  it("refuses a caller with no secret", async () => {
    const response = await POST(ask())

    expect(response.status).toBe(401)
    expect(retryFailedWebhooks).not.toHaveBeenCalled()
  })

  it("refuses the wrong secret", async () => {
    const response = await POST(ask("Bearer not-the-secret-but-long-enough-to-pass"))

    expect(response.status).toBe(401)
    expect(retryFailedWebhooks).not.toHaveBeenCalled()
  })

  it("refuses the right secret offered the wrong way", async () => {
    // The scheme is part of what is compared, so a bare token is not enough.
    const response = await POST(ask(SECRET))

    expect(response.status).toBe(401)
    expect(retryFailedWebhooks).not.toHaveBeenCalled()
  })

  it("refuses a prefix of the secret", async () => {
    /*
     * The comparison folds the length check in rather than returning on it,
     * so a shorter candidate is no faster to refuse than a wrong one of the
     * same length. What is asserted here is only that it is refused.
     */
    const response = await POST(ask(`Bearer ${SECRET.slice(0, 20)}`))

    expect(response.status).toBe(401)
    expect(retryFailedWebhooks).not.toHaveBeenCalled()
  })

  it("says nothing about the endpoint to a caller it refused", async () => {
    const response = await POST(ask("Bearer wrong"))

    expect(await response.json()).toStrictEqual({ error: "This endpoint is not open." })
  })

  it("drains the Connect backlog for a caller that has the secret", async () => {
    const response = await POST(ask(`Bearer ${SECRET}`))

    expect(response.status).toBe(200)
    expect(retryFailedWebhooks).toHaveBeenCalledWith({
      source: "connect",
      handlers: {},
      now: expect.any(Date) as Date,
    })
  })

  it("dispatches against the same map the delivery endpoint uses", async () => {
    // The whole reason that map is its own module. A second one that had
    // drifted would make every retry of a type it had lost unhandled.
    const map = { "payment_intent.succeeded": vi.fn() }

    handlersFor.mockReturnValue(map)

    await POST(ask(`Bearer ${SECRET}`))

    expect(retryFailedWebhooks).toHaveBeenCalledWith(expect.objectContaining({ handlers: map }))
  })

  it("builds the map and claims on one clock", async () => {
    /*
     * The same instance, not merely the same moment. Two `new Date()` calls a
     * microsecond apart usually land in one millisecond, so an equality check
     * here would pass against a route holding two clocks — which is the shape
     * of every "works on my machine" bug about time.
     */
    await POST(ask(`Bearer ${SECRET}`))

    const [[run]] = retryFailedWebhooks.mock.calls as [[{ now: Date }]]
    const [[builtFor]] = handlersFor.mock.calls as [[Date]]

    expect(builtFor).toBe(run.now)
  })

  it("answers with what the run actually did", async () => {
    // Not a bare 200. The summary is the only way anything finds out that a
    // run abandoned a delivery.
    retryFailedWebhooks.mockResolvedValue({ processed: 3, failed: 1, abandoned: 1 })

    const response = await POST(ask(`Bearer ${SECRET}`))

    expect(await response.json()).toStrictEqual({ processed: 3, failed: 1, abandoned: 1 })
  })

  it("waits for the run rather than answering ahead of it", async () => {
    /*
     * The opposite of the delivery endpoint, which acknowledges first because
     * Stripe retries anything slow. A scheduler has no such deadline, and a
     * 200 sent before the work would make every failure invisible.
     */
    let finished = false

    retryFailedWebhooks.mockImplementation(async () => {
      await Promise.resolve()
      finished = true
      return { processed: 1, failed: 0, abandoned: 0 }
    })

    await POST(ask(`Bearer ${SECRET}`))

    expect(finished).toBe(true)
  })

  it("tells the scheduler when a run could not be completed", async () => {
    // A database that cannot take writes. The claimed deliveries come back
    // when their leases expire; what matters is that this is not a 200.
    retryFailedWebhooks.mockRejectedValue(new Error("the database is gone"))

    const response = await POST(ask(`Bearer ${SECRET}`))

    expect(response.status).toBe(500)
    expect(await response.json()).toStrictEqual({ error: "The run could not be completed." })
  })
})
