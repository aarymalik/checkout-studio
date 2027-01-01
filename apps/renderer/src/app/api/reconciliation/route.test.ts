import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as Api from "@checkout-studio/api"
import type * as ObservabilityModule from "@checkout-studio/observability"

/**
 * Where the scheduler asks us to check that Stripe and our records agree.
 *
 * The sweep is tested where it lives. What is left here is the gate and what
 * the caller is told: that nothing happens without the secret, that the run's
 * result comes back rather than a bare 200, and that a sweep which could not
 * run at all answers with a status the scheduler will notice.
 */

const SECRET = "test-webhook-retry-secret-at-least-32-bytes"

const { sweepAccounts, warn, error } = vi.hoisted(() => ({
  sweepAccounts: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  // The real `secretsMatch`: it is the gate, and mocking it would leave these
  // tests passing against a route that compared nothing.
  const actual = await importOriginal<typeof Api>()

  return { secretsMatch: actual.secretsMatch, sweepAccounts }
})

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, warn, error } }
})

const { POST } = await import("./route")

const WINDOW_START = new Date("2026-06-15T11:02:00.000Z")
const WINDOW_END = new Date("2026-06-15T12:02:00.000Z")

function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    accounts: 3,
    skipped: 0,
    discrepancies: 0,
    orphans: 0,
    failed: 0,
    ...overrides,
  }
}

function ask(authorization?: string): Request {
  return new Request("https://checkout.example.test/api/reconciliation", {
    method: "POST",
    ...(authorization === undefined ? {} : { headers: { authorization } }),
  })
}

beforeEach(() => {
  sweepAccounts.mockReset()
  warn.mockReset()
  error.mockReset()
  sweepAccounts.mockResolvedValue(summary())
})

describe("the gate", () => {
  it("refuses a caller with no authorization at all", async () => {
    const response = await POST(ask())

    expect(response.status).toBe(401)
    expect(sweepAccounts).not.toHaveBeenCalled()
  })

  it("refuses a caller offering the wrong secret", async () => {
    const response = await POST(ask("Bearer not-the-secret-but-long-enough-to-try"))

    expect(response.status).toBe(401)
    expect(sweepAccounts).not.toHaveBeenCalled()
  })

  it("refuses the secret without its scheme", async () => {
    expect((await POST(ask(SECRET))).status).toBe(401)
  })

  it("lets the scheduler through", async () => {
    expect((await POST(ask(`Bearer ${SECRET}`))).status).toBe(200)
  })

  /*
   * A near miss written down is a secret written down, and this is a public
   * URL that things crawling the internet will knock on.
   */
  it("never writes down what was offered", async () => {
    await POST(ask("Bearer almost-the-right-secret-but-not-quite"))

    expect(warn).toHaveBeenCalledWith("reconciliation.refused")

    for (const call of warn.mock.calls) {
      expect(JSON.stringify(call)).not.toContain("almost-the-right-secret")
    }
  })

  it("says nothing about why it refused", async () => {
    const response = await POST(ask("Bearer wrong"))

    expect(await response.json()).toStrictEqual({ error: "This endpoint is not open." })
  })
})

describe("what the scheduler is told", () => {
  /*
   * The summary is the only way anything learns that a run left accounts
   * unreached or that an account could not be checked. A bare 200 would make
   * both invisible.
   */
  it("answers with what the sweep found", async () => {
    sweepAccounts.mockResolvedValue(
      summary({ accounts: 2, skipped: 4, discrepancies: 5, orphans: 1, failed: 1 }),
    )

    const response = await POST(ask(`Bearer ${SECRET}`))

    expect(await response.json()).toStrictEqual({
      windowStart: WINDOW_START.toISOString(),
      windowEnd: WINDOW_END.toISOString(),
      accounts: 2,
      skipped: 4,
      discrepancies: 5,
      orphans: 1,
      failed: 1,
    })
  })

  /*
   * A Date serialises to the same string either way, but saying so here means
   * the contract does not depend on JSON.stringify's treatment of Date.
   */
  it("writes the window as two timestamps", async () => {
    const body = (await (await POST(ask(`Bearer ${SECRET}`))).json()) as Record<string, unknown>

    expect(body["windowStart"]).toBe("2026-06-15T11:02:00.000Z")
    expect(body["windowEnd"]).toBe("2026-06-15T12:02:00.000Z")
  })

  it("asks the sweep to measure its window from now", async () => {
    const before = Date.now()

    await POST(ask(`Bearer ${SECRET}`))

    const [asked] = sweepAccounts.mock.calls[0] as [{ now: Date; secretKey: string }]

    expect(asked.now.getTime()).toBeGreaterThanOrEqual(before)
    expect(asked.now.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it("hands over the platform key the listings are read with", async () => {
    await POST(ask(`Bearer ${SECRET}`))

    const [asked] = sweepAccounts.mock.calls[0] as [{ secretKey: string }]

    expect(asked.secretKey).not.toBe("")
  })
})

/**
 * An account that could not be checked is a row, not an exception, so reaching
 * the catch means something further out: the database refusing to write a
 * report, or the list of accounts being unreadable.
 */
describe("a sweep that could not run", () => {
  it("answers 500, so the scheduler sees it", async () => {
    sweepAccounts.mockRejectedValue(new Error("the report is unwritable"))

    const response = await POST(ask(`Bearer ${SECRET}`))

    expect(response.status).toBe(500)
    expect(await response.json()).toStrictEqual({ error: "The sweep could not be completed." })
  })

  it("writes down why", async () => {
    sweepAccounts.mockRejectedValue(new Error("the report is unwritable"))

    await POST(ask(`Bearer ${SECRET}`))

    expect(error).toHaveBeenCalledWith(
      "reconciliation.failed",
      expect.objectContaining({ message: "the report is unwritable" }),
    )
  })

  it("writes down a rejection that was never an Error", async () => {
    sweepAccounts.mockRejectedValue("dropped")

    await POST(ask(`Bearer ${SECRET}`))

    expect(error).toHaveBeenCalledWith(
      "reconciliation.failed",
      expect.objectContaining({ message: "dropped" }),
    )
  })
})
