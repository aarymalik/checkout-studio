import type { Quote, Selections } from "@checkout-studio/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { startPayment } from "./start"

/**
 * Asking the server to start a payment.
 *
 * What the server decides is tested where the server is. What is left here
 * is the conversation: that no amount is sent, that a refusal keeps the
 * reason the server gave, and that a refusal is the same shape the rest of
 * the checkout already speaks.
 */

const QUOTE = { quoteId: "qt_1", total: 1999, signature: "sig" } as unknown as Quote
const CART: Selections = { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] }

const INPUT = { pageId: "page_1", sessionId: "cs_1", quote: QUOTE, selections: CART }

const fetchMock = vi.fn()

/** A fresh Response each call: a body can only be read once. */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

function sent(): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return JSON.parse(String(init.body)) as Record<string, unknown>
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("starting one", () => {
  it("posts the quote and the basket it priced", async () => {
    answers({ clientSecret: "pi_1_secret" })

    await startPayment(INPUT)

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/checkout/intent")
    expect(sent()).toStrictEqual({
      pageId: "page_1",
      sessionId: "cs_1",
      quote: QUOTE,
      selections: CART,
    })
  })

  it("hands back the client secret", async () => {
    answers({ clientSecret: "pi_1_secret" })

    expect(await startPayment(INPUT)).toStrictEqual({ ok: true, clientSecret: "pi_1_secret" })
  })

  it("passes a signal on, so a caller can give up", async () => {
    answers({ clientSecret: "pi_1_secret" })
    const controller = new AbortController()

    await startPayment(INPUT, controller.signal)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBe(controller.signal)
  })
})

describe("when it cannot start", () => {
  it("keeps the server's reason, which says which of several things it was", async () => {
    answers({ problem: { code: "drift", message: "The price has changed." } }, 409)

    expect(await startPayment(INPUT)).toStrictEqual({
      ok: false,
      problem: { code: "drift", message: "The price has changed." },
    })
  })

  it("calls a checkout that has gone unavailable", async () => {
    answers({ error: "This shop has closed." }, 404)

    expect(await startPayment(INPUT)).toStrictEqual({
      ok: false,
      problem: { code: "unavailable", message: "This shop has closed." },
    })
  })

  it("has words of its own when the answer carries none", async () => {
    answers({}, 500)

    expect(await startPayment(INPUT)).toStrictEqual({
      ok: false,
      problem: { code: "unknown", message: "We could not start your payment just now." },
    })
  })

  it("does not call being asked to slow down unavailable", async () => {
    answers({ error: "Too many requests. Try again shortly." }, 429)

    expect(await startPayment(INPUT)).toMatchObject({
      ok: false,
      problem: { code: "unknown", message: "Too many requests. Try again shortly." },
    })
  })

  it("survives a gateway answering instead of us", async () => {
    fetchMock.mockResolvedValue(new Response("<html>502</html>", { status: 502 }))

    expect(await startPayment(INPUT)).toMatchObject({ ok: false, problem: { code: "unknown" } })
  })

  it("refuses a success that carried no secret", async () => {
    answers({ clientSecret: "" })

    expect((await startPayment(INPUT)).ok).toBe(false)
  })

  it("refuses a secret that arrived with a failure", async () => {
    // Nothing should send one. A proxy rewriting a body is where trusting
    // it would mount a payment form against a secret nobody issued.
    answers({ clientSecret: "pi_1_secret" }, 500)

    expect((await startPayment(INPUT)).ok).toBe(false)
  })

  it("lets a rejection reach the caller rather than turning it into a problem", async () => {
    fetchMock.mockRejectedValue(new DOMException("Aborted", "AbortError"))

    await expect(startPayment(INPUT)).rejects.toThrow("Aborted")
  })
})
