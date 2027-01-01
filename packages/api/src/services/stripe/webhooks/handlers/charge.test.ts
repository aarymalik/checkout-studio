import type * as ObservabilityModule from "@checkout-studio/observability"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "../event"

/**
 * Money going back out of an order.
 *
 * What is recorded comes from Stripe and never from the event, which is the
 * same rule the payment handler follows for the same reason. The rest is
 * about the ways this ends quietly: a refund is the merchant doing
 * something deliberate, so a charge that is not ours and a delivery that
 * arrived behind a later one are both ordinary, and neither is a failure.
 */

const KEY = "sk_test_platform"

const CHARGE = {
  id: "ch_1",
  object: "charge",
  payment_intent: "pi_1",
  amount: 10_000,
  amount_refunded: 2_500,
  currency: "gbp",
}

const { recordRefund, info } = vi.hoisted(() => ({
  recordRefund: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  orderRepository: { recordRefund },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info } }
})

const { handleChargeRefunded } = await import("./charge")

const fetchMock = vi.fn()

/** The charge as Stripe describes it when asked. */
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
    type: "charge.refunded",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: { id: "ch_1", amount_refunded: 1 } } },
    createdAt: new Date("2026-06-15T12:00:00.000Z"),
    ...overrides,
  }
}

function run(overrides: Partial<StripeEvent> = {}): Promise<void> {
  return handleChargeRefunded(event(overrides), { secretKey: KEY })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  answers(CHARGE)
  recordRefund.mockResolvedValue("recorded")
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a refund against an order", () => {
  it("records what Stripe says has come back, not what the event carries", async () => {
    // The event says 1. Stripe says 2,500. An order built from the event
    // would record a refund that is a photograph of one.
    await run()

    expect(recordRefund).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      amountRefunded: 2_500,
    })
  })

  it("asks about the charge the event names", async () => {
    await run({ payload: { data: { object: { id: "ch_other" } } } })

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect(url).toBe("https://api.stripe.com/v1/charges/ch_other")
  })

  it("asks on the merchant's account, where a direct charge lives", async () => {
    await run()

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect((init.headers as Record<string, string>)["stripe-account"]).toBe("acct_merchant")
  })

  it("keys the order on the payment, not on the charge", async () => {
    // An order is keyed on the payment intent. The charge id would find
    // nothing, which is a silent no-op rather than an error.
    await run()

    expect(recordRefund).toHaveBeenCalledWith(
      expect.objectContaining({ stripePaymentIntentId: "pi_1" }),
    )
  })

  it("says what it did", async () => {
    await run()

    expect(info).toHaveBeenCalledWith("webhook.refund.handled", {
      chargeId: "ch_1",
      intentId: "pi_1",
      amountRefunded: 2_500,
      outcome: "recorded",
    })
  })
})

describe("a refund that changes nothing", () => {
  it("ignores a charge that settled no payment of ours", async () => {
    // A charge made without an intent, which ours never are.
    answers({ ...CHARGE, payment_intent: null })

    await run()

    expect(recordRefund).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith("webhook.refund.not_ours", {
      chargeId: "ch_1",
      account: "acct_merchant",
    })
  })

  it("ignores a payment we made no order for", async () => {
    recordRefund.mockResolvedValue("unknown")

    await run()

    expect(info).toHaveBeenCalledWith("webhook.refund.not_ours", {
      chargeId: "ch_1",
      intentId: "pi_1",
      account: "acct_merchant",
    })
  })

  it("does not raise a delivery that arrived behind a later one", async () => {
    /*
     * Two refunds delivered backwards. The repository refused to write the
     * smaller total over the larger, which is the correct outcome: failing
     * the row would queue a retry that reaches the same answer for ever.
     */
    recordRefund.mockResolvedValue("stale")

    await expect(run()).resolves.toBeUndefined()

    expect(info).toHaveBeenCalledWith("webhook.refund.handled", {
      chargeId: "ch_1",
      intentId: "pi_1",
      amountRefunded: 2_500,
      outcome: "stale",
    })
  })
})

describe("an event it cannot act on", () => {
  it("refuses one naming no charge", async () => {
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

  it("raises a Stripe that will not describe the charge", async () => {
    // This one could succeed on a retry, unlike the quiet endings above.
    answers({ error: { message: "No such charge" } }, 404)

    await expect(run()).rejects.toThrow("No such charge")

    expect(recordRefund).not.toHaveBeenCalled()
  })
})
