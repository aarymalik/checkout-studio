import type * as ObservabilityModule from "@checkout-studio/observability"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "../event"

/**
 * A customer's bank asking for their money back.
 *
 * What is written comes from Stripe and never from the event, which is why
 * one handler serves both of § Disputes' events — so most of these run the
 * same event body against different answers from Stripe and check that the
 * order follows the dispute rather than the delivery. The rest is the two
 * kinds of ending: a dispute that is not ours, which is ordinary, and a
 * status we have never seen, which is not.
 */

const KEY = "sk_test_platform"

const DISPUTE = {
  id: "dp_1",
  object: "dispute",
  charge: "ch_1",
  payment_intent: "pi_1",
  amount: 10_000,
  currency: "gbp",
  reason: "fraudulent",
  status: "needs_response",
}

const { recordDispute, info } = vi.hoisted(() => ({
  recordDispute: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  orderRepository: { recordDispute },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info } }
})

const { handleChargeDispute } = await import("./dispute")

const fetchMock = vi.fn()

/** The dispute as Stripe describes it when asked. */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

function event(overrides: Partial<StripeEvent> = {}): StripeEvent {
  return {
    id: "evt_1",
    type: "charge.dispute.created",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: { id: "dp_1", status: "warning_closed" } } },
    ...overrides,
  }
}

function run(overrides: Partial<StripeEvent> = {}): Promise<void> {
  return handleChargeDispute(event(overrides), { secretKey: KEY })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  answers(DISPUTE)
  recordDispute.mockResolvedValue("recorded")
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a dispute against an order", () => {
  it("records where Stripe says the dispute stands, not what the event carries", async () => {
    // The event says `warning_closed`, which would leave the order
    // undisputed. Stripe says `needs_response`, which is an open dispute.
    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
    })
  })

  it("asks about the dispute the event names", async () => {
    await run({ payload: { data: { object: { id: "dp_other" } } } })

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect(url).toBe("https://api.stripe.com/v1/disputes/dp_other")
  })

  it("asks on the merchant's account, where a direct charge is disputed", async () => {
    await run()

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect((init.headers as Record<string, string>)["stripe-account"]).toBe("acct_merchant")
  })

  it("keys the order on the payment, not on the charge", async () => {
    await run()

    expect(recordDispute).toHaveBeenCalledWith(
      expect.objectContaining({ stripePaymentIntentId: "pi_1" }),
    )
  })

  it("says what it did, and which event woke it", async () => {
    await run()

    expect(info).toHaveBeenCalledWith("webhook.dispute.handled", {
      disputeId: "dp_1",
      intentId: "pi_1",
      type: "charge.dispute.created",
      status: "needs_response",
      disputeStatus: "open",
      outcome: "recorded",
    })
  })

  it("reaches the same place whichever event delivered it", async () => {
    // One handler for both, because the dispute is retrieved: the name of
    // the event that woke us is not information.
    await run({ type: "charge.dispute.closed" })

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
    })
  })

  it("settles the order when a `created` arrives after the dispute closed", async () => {
    // A redelivery. Keyed on the event's name it would have written `open`
    // over a settled order with no event left to clear it.
    answers({ ...DISPUTE, status: "lost" })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "lost",
    })
  })
})

describe("Stripe's seven statuses against an order's four", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["needs_response", "open"],
    ["under_review", "open"],
    ["warning_needs_response", "open"],
    ["warning_under_review", "open"],
    ["warning_closed", "none"],
    ["won", "won"],
    ["lost", "lost"],
  ]

  it.each(cases)("reads %s as %s", async (stripeStatus, disputeStatus) => {
    answers({ ...DISPUTE, status: stripeStatus })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus,
    })
  })

  it("leaves no dispute behind when an inquiry closes without becoming one", async () => {
    // The reason `none` is one of the four. An inquiry travels by the same
    // two events as a dispute does.
    answers({ ...DISPUTE, status: "warning_closed" })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "none",
    })
  })
})

describe("a dispute that changes nothing", () => {
  it("ignores one against a charge that settled no payment of ours", async () => {
    answers({ ...DISPUTE, payment_intent: null })

    await run()

    expect(recordDispute).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith("webhook.dispute.not_ours", {
      disputeId: "dp_1",
      account: "acct_merchant",
    })
  })

  it("ignores a payment we made no order for", async () => {
    recordDispute.mockResolvedValue("unknown")

    await run()

    expect(info).toHaveBeenCalledWith("webhook.dispute.not_ours", {
      disputeId: "dp_1",
      intentId: "pi_1",
      account: "acct_merchant",
    })
  })

  it("does not raise a delivery that arrived behind the one that settled it", async () => {
    /*
     * The repository refused to reopen a settled dispute, which is the
     * correct outcome: failing the row would queue a retry that reaches
     * the same answer for ever.
     */
    recordDispute.mockResolvedValue("stale")

    await expect(run()).resolves.toBeUndefined()

    expect(info).toHaveBeenCalledWith("webhook.dispute.handled", {
      disputeId: "dp_1",
      intentId: "pi_1",
      type: "charge.dispute.created",
      status: "needs_response",
      disputeStatus: "open",
      outcome: "stale",
    })
  })

  it("does not look up a status for a dispute that is not ours", async () => {
    // A merchant's own dispute in some state we have not seen is not worth
    // failing a row over, so the payment is checked first.
    answers({ ...DISPUTE, payment_intent: null, status: "something_new" })

    await expect(run()).resolves.toBeUndefined()
  })
})

describe("an event it cannot act on", () => {
  it("refuses one naming no dispute", async () => {
    await expect(run({ payload: { data: { object: {} } } })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses one with no data at all", async () => {
    await expect(run({ payload: {} })).rejects.toThrow("evt_1")
  })

  it("refuses one about no connected account", async () => {
    // There would be no account to ask Stripe on. The route rejects these
    // before anything is recorded, so the only way here is a caller that
    // skipped the check.
    await expect(run({ account: null })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("raises a Stripe that will not describe the dispute", async () => {
    answers({ error: { message: "No such dispute" } }, 404)

    await expect(run()).rejects.toThrow("No such dispute")

    expect(recordDispute).not.toHaveBeenCalled()
  })

  it("raises a status it has never seen rather than guessing at one", async () => {
    // Guessing would write an invented state onto a financial record.
    answers({ ...DISPUTE, status: "needs_arbitration" })

    await expect(run()).rejects.toThrow("needs_arbitration")

    expect(recordDispute).not.toHaveBeenCalled()
  })

  it("does not read an inherited property as a status", async () => {
    // The status keys a plain object, and a plain object inherits
    // `toString`.
    answers({ ...DISPUTE, status: "toString" })

    await expect(run()).rejects.toThrow("toString")

    expect(recordDispute).not.toHaveBeenCalled()
  })
})
