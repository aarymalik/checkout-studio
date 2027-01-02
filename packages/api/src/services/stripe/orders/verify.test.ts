import { describe, expect, it } from "vitest"

import type { RetrievedIntent } from "../intents/retrieve"
import { verifyPayment } from "./verify"

/**
 * Deciding whether a payment may become an order.
 *
 * Both sides of every comparison are ours: Stripe's record of what was
 * taken, and the quote frozen when the intent was created. So each of these
 * is a way the two can stop agreeing, and every one of them has to stop the
 * order rather than round it off.
 */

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
    {
      nodeId: "node_2",
      kind: "shipping",
      label: "Post",
      quantity: 1,
      unitAmount: 500,
      amount: 500,
    },
  ],
  subtotal: 8_000,
  discount: 0,
  shipping: 500,
  tax: 1_500,
  total: 10_000,
  notices: [],
}

const EXPECTED = { pageId: "page_1", revisionId: "rev_1", quote: QUOTE }

const INTENT: RetrievedIntent = {
  id: "pi_1",
  status: "succeeded",
  amountReceived: 10_000,
  currency: "gbp",
  metadata: { pageId: "page_1", revisionId: "rev_1", quoteId: "qt_1" },
  createdAt: new Date("2026-06-15T11:58:30.000Z"),
  method: "card",
}

function intent(overrides: Partial<RetrievedIntent> = {}): RetrievedIntent {
  return { ...INTENT, ...overrides }
}

describe("a payment that may become an order", () => {
  it("is accepted", () => {
    const check = verifyPayment(intent(), EXPECTED)

    expect(check.ok).toBe(true)
  })

  it("comes back with the lines the order freezes", () => {
    const check = verifyPayment(intent(), EXPECTED)

    expect(check.ok && check.cart).toStrictEqual({
      currency: "GBP",
      lineItems: QUOTE.lineItems,
      subtotal: 8_000,
      discount: 0,
      shipping: 500,
      tax: 1_500,
      total: 10_000,
    })
  })

  it("is accepted when the currencies are written differently", () => {
    // Stripe writes lower case; a quote carries whatever the merchant set.
    const check = verifyPayment(intent({ currency: "GBP" }), {
      ...EXPECTED,
      quote: { ...QUOTE, currency: "gbp" },
    })

    expect(check.ok).toBe(true)
  })

  it("does not mind what else the quote carries", () => {
    // An order is built from none of the signature, the expiry or the
    // notices, and refusing a payment because one of them changed shape
    // would be refusing over a field this never reads.
    const { signature: _signature, notices: _notices, ...bare } = QUOTE

    expect(verifyPayment(intent(), { ...EXPECTED, quote: bare }).ok).toBe(true)
  })
})

describe("a payment that may not", () => {
  it("is refused when the session has no quote", () => {
    const check = verifyPayment(intent(), { ...EXPECTED, quote: null })

    expect(check).toStrictEqual({
      ok: false,
      reason: "unpriced",
      detail: "The session has no quote an order can be built from.",
    })
  })

  it("is refused when the stored quote is not one", () => {
    const check = verifyPayment(intent(), { ...EXPECTED, quote: { total: "ten thousand" } })

    expect(check.ok).toBe(false)
    expect(!check.ok && check.reason).toBe("unpriced")
  })

  it("is refused as unpriced, not unpaid, when only the total is unreadable", () => {
    /*
     * A total that is text is a row we cannot build an order from, and
     * saying the amount did not match would describe a disagreement
     * between two numbers when one of them is not a number.
     */
    const check = verifyPayment(intent(), { ...EXPECTED, quote: { ...QUOTE, total: "10000" } })

    expect(!check.ok && check.reason).toBe("unpriced")
  })

  it("is refused when a total is not a whole number of minor units", () => {
    const check = verifyPayment(intent(), { ...EXPECTED, quote: { ...QUOTE, total: 10_000.5 } })

    expect(!check.ok && check.reason).toBe("unpriced")
  })

  it("is refused when a line is not one", () => {
    const check = verifyPayment(intent(), {
      ...EXPECTED,
      quote: { ...QUOTE, lineItems: [{ nodeId: "node_1", kind: "mystery" }] },
    })

    expect(!check.ok && check.reason).toBe("unpriced")
  })

  it("is refused when Stripe does not call it succeeded", () => {
    const check = verifyPayment(intent({ status: "requires_action" }), EXPECTED)

    expect(check).toStrictEqual({
      ok: false,
      reason: "unpaid",
      detail: "Stripe calls this payment requires_action.",
    })
  })

  it("is refused when it names another page", () => {
    /*
     * Who it is for comes before what it cost: comparing an amount across
     * two different carts answers a question nobody asked.
     */
    const check = verifyPayment(
      intent({ metadata: { pageId: "page_2", revisionId: "rev_1" } }),
      EXPECTED,
    )

    expect(check).toStrictEqual({
      ok: false,
      reason: "page",
      detail: "The payment names page page_2.",
    })
  })

  it("is refused when it names no page at all", () => {
    const check = verifyPayment(intent({ metadata: {} }), EXPECTED)

    expect(check).toStrictEqual({
      ok: false,
      reason: "page",
      detail: "The payment names page nothing.",
    })
  })

  it("is refused when it names another revision", () => {
    const check = verifyPayment(
      intent({ metadata: { pageId: "page_1", revisionId: "rev_2" } }),
      EXPECTED,
    )

    expect(check).toStrictEqual({
      ok: false,
      reason: "revision",
      detail: "The payment names revision rev_2.",
    })
  })

  it("is refused when it was paid in another currency", () => {
    const check = verifyPayment(intent({ currency: "usd" }), EXPECTED)

    expect(check).toStrictEqual({
      ok: false,
      reason: "currency",
      detail: "Paid in usd, quoted in GBP.",
    })
  })

  it("is refused when less arrived than was quoted", () => {
    const check = verifyPayment(intent({ amountReceived: 9_900 }), EXPECTED)

    expect(check).toStrictEqual({
      ok: false,
      reason: "amount",
      detail: "Received 9900, quoted 10000.",
    })
  })

  it("is refused when more arrived than was quoted", () => {
    // Not a gift. Two sides that disagree are two sides that disagree.
    const check = verifyPayment(intent({ amountReceived: 10_100 }), EXPECTED)

    expect(!check.ok && check.reason).toBe("amount")
  })

  it("is refused when nothing arrived at all", () => {
    const check = verifyPayment(intent({ amountReceived: 0 }), EXPECTED)

    expect(!check.ok && check.reason).toBe("amount")
  })

  it("says Stripe's word for an unpaid intent before anything else", () => {
    // A refunded payment retrieved again is not succeeded, and saying its
    // amount no longer matches would describe the wrong problem.
    const check = verifyPayment(
      intent({ status: "canceled", amountReceived: 0, currency: "usd" }),
      EXPECTED,
    )

    expect(!check.ok && check.reason).toBe("unpaid")
  })
})
