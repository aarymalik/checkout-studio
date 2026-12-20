import type * as ObservabilityModule from "@checkout-studio/observability"
import { AppError } from "@checkout-studio/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "../event"

/**
 * Turning a payment that succeeded into an order.
 *
 * Three things are being tested. What is recorded comes from Stripe and from
 * the quote we froze, never from the event. A payment with no session of
 * ours is ignored rather than failed, because a merchant's own account is
 * theirs to take payments on. And anything that does not add up stops
 * everything, loudly, since both sides of every comparison are ours.
 */

const KEY = "sk_test_platform"
const NOW = new Date("2026-06-15T12:00:00.000Z")

const QUOTE = {
  quoteId: "qt_1",
  signature: "sig",
  expiresAt: "2026-06-15T12:15:00.000Z",
  currency: "GBP",
  lineItems: [
    {
      nodeId: "node_1",
      kind: "product",
      label: "A thing",
      quantity: 2,
      unitAmount: 4_000,
      amount: 8_000,
    },
  ],
  subtotal: 8_000,
  discount: 0,
  shipping: 500,
  tax: 1_500,
  total: 10_000,
  notices: [],
}

const SESSION = {
  id: "cs_1",
  pageId: "page_1",
  revisionId: "rev_1",
  quote: QUOTE,
}

const INTENT = {
  id: "pi_1",
  object: "payment_intent",
  status: "succeeded",
  amount: 10_000,
  amount_received: 10_000,
  currency: "gbp",
  metadata: { pageId: "page_1", revisionId: "rev_1", quoteId: "qt_1" },
}

const { findByIntent, record, info } = vi.hoisted(() => ({
  findByIntent: vi.fn(),
  record: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  checkoutSessionRepository: { findByIntent },
  orderRepository: { record },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info } }
})

const { handlePaymentSucceeded } = await import("./paymentIntent")

const fetchMock = vi.fn()

/** The intent as Stripe describes it when asked. */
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
    type: "payment_intent.succeeded",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: { id: "pi_1", amount_received: 1 } } },
    ...overrides,
  }
}

function run(overrides: Partial<StripeEvent> = {}): Promise<void> {
  return handlePaymentSucceeded(event(overrides), { secretKey: KEY, now: NOW })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  answers(INTENT)
  findByIntent.mockResolvedValue(SESSION)
  record.mockResolvedValue({ id: "ord_1", created: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a payment that becomes an order", () => {
  it("is recorded with the lines that were quoted", async () => {
    await run()

    expect(record).toHaveBeenCalledWith({
      checkoutSessionId: "cs_1",
      pageId: "page_1",
      revisionId: "rev_1",
      stripeAccountId: "acct_merchant",
      stripePaymentIntentId: "pi_1",
      currency: "GBP",
      subtotal: 8_000,
      discount: 0,
      tax: 1_500,
      shipping: 500,
      total: 10_000,
      items: QUOTE.lineItems,
    })
  })

  it("asks Stripe what was taken rather than reading the event", async () => {
    /*
     * The event says one thing and Stripe another. What is stored has to be
     * Stripe's, or a replayed delivery could write any total it liked.
     */
    await run({
      payload: { data: { object: { id: "pi_1", amount_received: 50, currency: "usd" } } },
    })

    const [url] = fetchMock.mock.calls[0] as [string]

    expect(url).toContain("pi_1")
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ total: 10_000 }))
  })

  it("says a new order is new", async () => {
    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.order.created",
      expect.objectContaining({
        orderId: "ord_1",
      }),
    )
  })

  it("says a repeat delivery is not", async () => {
    // What a confirmation email will hang off. A second delivery reading as
    // a fresh order in the log would hide the thing the constraint proves.
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.order.duplicate",
      expect.objectContaining({
        orderId: "ord_1",
      }),
    )
  })
})

describe("a payment that is not ours", () => {
  it("is ignored rather than failed", async () => {
    /*
     * A merchant's own account is theirs to take payments on, from their
     * dashboard or from another integration entirely, and those arrive here
     * looking exactly like this.
     */
    findByIntent.mockResolvedValue(null)

    await expect(run()).resolves.toBeUndefined()

    expect(record).not.toHaveBeenCalled()
  })

  it("is said out loud, because the other thing that looks like this is worse", async () => {
    findByIntent.mockResolvedValue(null)

    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.payment.not_ours",
      expect.objectContaining({ intentId: "pi_1" }),
    )
  })
})

describe("a payment that does not add up", () => {
  it("stops, with the code the spec names", async () => {
    answers({ ...INTENT, amount_received: 9_000 })

    await expect(run()).rejects.toMatchObject({
      code: "PAYMENT_AMOUNT_MISMATCH",
      severity: "critical",
      recoverability: "fatal",
    })

    expect(record).not.toHaveBeenCalled()
  })

  it("keeps what disagreed, for whoever reads the row", async () => {
    answers({ ...INTENT, amount_received: 9_000 })

    const error = await run().catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).message).toContain("9000")
    expect((error as AppError).context["reason"]).toBe("amount")
  })

  it("stops when the payment names another page", async () => {
    answers({ ...INTENT, metadata: { pageId: "page_2", revisionId: "rev_1" } })

    await expect(run()).rejects.toMatchObject({ code: "PAYMENT_AMOUNT_MISMATCH" })
    expect(record).not.toHaveBeenCalled()
  })

  it("stops when the session kept no quote", async () => {
    findByIntent.mockResolvedValue({ ...SESSION, quote: null })

    await expect(run()).rejects.toMatchObject({ code: "PAYMENT_AMOUNT_MISMATCH" })
    expect(record).not.toHaveBeenCalled()
  })
})

describe("an event it cannot act on", () => {
  it("refuses one naming no payment intent", async () => {
    await expect(run({ payload: { data: { object: {} } } })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses one with no data at all", async () => {
    await expect(run({ payload: {} })).rejects.toThrow("evt_1")
  })

  it("refuses one about no connected account", async () => {
    // The route rejects these before anything is recorded, so the only way
    // here is a caller that skipped the check.
    await expect(run({ account: null })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("raises a Stripe that will not describe the payment", async () => {
    answers({ error: { message: "No such payment_intent" } }, 404)

    await expect(run()).rejects.toThrow("No such payment_intent")

    expect(findByIntent).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })
})
