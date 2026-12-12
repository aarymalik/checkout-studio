import type { Quote, Selections } from "@checkout-studio/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { checkoutSource } from "./source"

/**
 * The implementation of the seam Phase 11 left open.
 *
 * What the server decides is tested where the server is. What is left here
 * is the conversation: that the session is carried, that a refusal still
 * says what it was, and that an abort reaches the provider as a rejection
 * rather than as a total that has gone.
 */

const CART: Selections = { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] }

const QUOTE = { quoteId: "qt_1", total: 1999 } as unknown as Quote

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function answers(body: unknown, status = 200): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  )
}

/** What the last request carried. */
function sent(): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return JSON.parse(String(init.body)) as Record<string, unknown>
}

describe("asking for a price", () => {
  it("posts the page and the selections, and nothing about money", async () => {
    answers({ quote: QUOTE, sessionId: "cs_1" })

    await checkoutSource("page_1").quote(CART)

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/checkout/quote")
    expect(sent()).toStrictEqual({ pageId: "page_1", selections: CART })
  })

  it("hands back the quote the server computed", async () => {
    answers({ quote: QUOTE, sessionId: "cs_1" })

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({ ok: true, quote: QUOTE })
  })
})

describe("the session", () => {
  it("sends none on the first request", async () => {
    answers({ quote: QUOTE, sessionId: "cs_1" })

    await checkoutSource("page_1").quote(CART)

    expect(sent()).not.toHaveProperty("sessionId")
  })

  it("sends the one the server issued on every later request", async () => {
    const source = checkoutSource("page_1")

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    expect(sent()).toMatchObject({ sessionId: "cs_1" })
  })

  it("keeps the one that came back with a refused coupon", async () => {
    const source = checkoutSource("page_1")

    answers({ problem: { code: "coupon-rejected", message: "No." }, sessionId: "cs_1" })
    await source.quote({ ...CART, couponCode: "NOPE" })

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    // Otherwise every mistyped code would open a session of its own.
    expect(sent()).toMatchObject({ sessionId: "cs_1" })
  })

  it("keeps the one that came back with a cart the server would not price", async () => {
    /*
     * A refused coupon answers 200, so it alone never exercises this. A cart
     * the server refuses answers 409 and still carries the session it opened.
     */
    const source = checkoutSource("page_1")

    answers({ problem: { code: "unavailable", message: "Please reload." }, sessionId: "cs_1" }, 409)
    await source.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    expect(sent()).toMatchObject({ sessionId: "cs_1" })
  })

  it("follows the server when it issues a different one", async () => {
    const source = checkoutSource("page_1")

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_2" })
    await source.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_2" })
    await source.quote(CART)

    expect(sent()).toMatchObject({ sessionId: "cs_2" })
  })

  it("gives each page its own, because a session belongs to one", async () => {
    const first = checkoutSource("page_1")
    const second = checkoutSource("page_2")

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await first.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_2" })
    await second.quote(CART)

    expect(sent()).not.toMatchObject({ sessionId: "cs_1" })
  })
})

describe("when the answer is not a price", () => {
  it("passes the server's own problem through, which says more than a status", async () => {
    answers({
      problem: { code: "coupon-rejected", message: "This code has expired.", couponCode: "OLD" },
      sessionId: "cs_1",
    })

    const result = await checkoutSource("page_1").quote({ ...CART, couponCode: "OLD" })

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "coupon-rejected", message: "This code has expired.", couponCode: "OLD" },
    })
  })

  it("passes a refusal to price through as well", async () => {
    answers({ problem: { code: "unavailable", message: "Please reload." } }, 409)

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "unavailable", message: "Please reload." },
    })
  })

  it("calls a page that has gone unavailable, in the server's own words", async () => {
    // Deliberately not the wording this module would fall back to, or
    // discarding the server's would look identical to keeping it.
    answers({ error: "This shop has closed." }, 404)

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "unavailable", message: "This shop has closed." },
    })
  })

  it("has words of its own when a 404 carries none", async () => {
    answers({}, 404)

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "unavailable", message: "This checkout is no longer available." },
    })
  })

  it("does not trust a quote that arrived with a failure", async () => {
    // Nothing should send one. A proxy rewriting a body, or a server changed
    // in a hurry, is exactly the case where trusting it charges the wrong
    // price without anything looking wrong.
    answers({ quote: QUOTE, sessionId: "cs_1" }, 500)

    const result = await checkoutSource("page_1").quote(CART)

    expect(result.ok).toBe(false)
  })

  it("does not call being asked to slow down unavailable", async () => {
    // The checkout has not gone anywhere, and saying so would be wrong.
    answers({ error: "Too many requests. Try again shortly." }, 429)

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "unknown", message: "Too many requests. Try again shortly." },
    })
  })

  it("has its own words for a gateway answering instead of us", async () => {
    fetchMock.mockResolvedValue(new Response("<html>502</html>", { status: 502 }))

    const result = await checkoutSource("page_1").quote(CART)

    expect(result).toStrictEqual({
      ok: false,
      problem: { code: "unknown", message: "We could not work out your total just now." },
    })
  })

  it("refuses a 200 that carried no quote at all", async () => {
    answers({ sessionId: "cs_1" })

    const result = await checkoutSource("page_1").quote(CART)

    expect(result.ok).toBe(false)
  })
})

describe("aborting", () => {
  it("passes the signal on, so the provider can cancel a request", async () => {
    answers({ quote: QUOTE, sessionId: "cs_1" })
    const controller = new AbortController()

    await checkoutSource("page_1").quote(CART, controller.signal)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBe(controller.signal)
  })

  it("lets the rejection reach the provider rather than turning it into a problem", async () => {
    /*
     * The provider checks `aborted` before it reacts. A source that caught
     * this and returned a problem would blank a total the customer is still
     * looking at, every time they changed a quantity twice quickly.
     */
    fetchMock.mockRejectedValue(new DOMException("Aborted", "AbortError"))

    await expect(checkoutSource("page_1").quote(CART)).rejects.toThrow("Aborted")
  })
})

describe("the session the payment needs", () => {
  it("is nothing before the first quote", () => {
    expect(checkoutSource("page_1").sessionId()).toBeUndefined()
  })

  it("is what the server issued, once there has been one", async () => {
    const source = checkoutSource("page_1")
    answers({ quote: QUOTE, sessionId: "cs_1" })

    await source.quote(CART)

    expect(source.sessionId()).toBe("cs_1")
  })

  it("follows the server when it issues another", async () => {
    const source = checkoutSource("page_1")

    answers({ quote: QUOTE, sessionId: "cs_1" })
    await source.quote(CART)

    answers({ quote: QUOTE, sessionId: "cs_2" })
    await source.quote(CART)

    expect(source.sessionId()).toBe("cs_2")
  })
})
