import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createRefund } from "./create"

/**
 * Asking Stripe to send money back.
 *
 * Three things carry this. It asks against the payment, because that is
 * what an order is keyed on. It asks on the merchant's account, because the
 * money comes out of their balance. And a missing amount means "all of it",
 * which is not the same request as an amount of zero.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const REFUND = {
  id: "re_1",
  object: "refund",
  status: "pending",
  amount: 2_500,
  payment_intent: "pi_1",
}

const INPUT = {
  paymentIntentId: "pi_1",
  account: ACCOUNT,
  idempotencyKey: "rf_request_1",
}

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

function sent(): { url: string; init: RequestInit; form: URLSearchParams } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return { url, init, form: new URLSearchParams(String(init.body ?? "")) }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  answers(REFUND)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("asking for a refund", () => {
  it("asks against the payment, which is what an order is keyed on", async () => {
    await createRefund(INPUT, KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/refunds")
    expect(sent().form.get("payment_intent")).toBe("pi_1")
  })

  it("asks on the merchant's account, whose balance it comes out of", async () => {
    // "We never advance funds" is this header. Without it Stripe looks on
    // the platform's account and finds no such payment.
    await createRefund(INPUT, KEY)

    const headers = sent().init.headers as Record<string, string>

    expect(headers["stripe-account"]).toBe(ACCOUNT)
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`)
  })

  it("carries the key the caller chose", async () => {
    await createRefund(INPUT, KEY)

    expect((sent().init.headers as Record<string, string>)["idempotency-key"]).toBe("rf_request_1")
  })

  it("sends no amount when all of it is wanted", async () => {
    /*
     * Stripe reads a missing amount as everything still outstanding, and a
     * literal zero as a refund of nothing. The two requests are not the
     * same and must not be sent the same way.
     */
    await createRefund(INPUT, KEY)

    expect(sent().form.has("amount")).toBe(false)
  })

  it("sends a partial amount when one is given", async () => {
    await createRefund({ ...INPUT, amount: 2_500 }, KEY)

    expect(sent().form.get("amount")).toBe("2500")
  })

  it("sends an amount of zero as one, rather than as all of it", async () => {
    await createRefund({ ...INPUT, amount: 0 }, KEY)

    expect(sent().form.get("amount")).toBe("0")
  })

  it("sends no reason when none is given", async () => {
    await createRefund(INPUT, KEY)

    expect(sent().form.has("reason")).toBe(false)
  })

  it("sends one of Stripe's own reasons when there is one", async () => {
    await createRefund({ ...INPUT, reason: "requested_by_customer" }, KEY)

    expect(sent().form.get("reason")).toBe("requested_by_customer")
  })

  it("reports what Stripe is sending back", async () => {
    expect(await createRefund(INPUT, KEY)).toStrictEqual({
      ok: true,
      value: { id: "re_1", amount: 2_500, status: "pending" },
    })
  })

  it("reads a refund that already succeeded", async () => {
    answers({ ...REFUND, status: "succeeded" })

    expect(await createRefund(INPUT, KEY)).toMatchObject({
      ok: true,
      value: { status: "succeeded" },
    })
  })

  it("reads a refund Stripe refused to send as a refund all the same", async () => {
    // `failed` is an answer about a refund that exists, not an error. The
    // caller decides what to say about it.
    answers({ ...REFUND, status: "failed" })

    expect(await createRefund(INPUT, KEY)).toMatchObject({ ok: true, value: { status: "failed" } })
  })

  it("says the status is unknown rather than inventing one", async () => {
    answers({ id: "re_1", amount: 2_500 })

    expect(await createRefund(INPUT, KEY)).toMatchObject({
      ok: true,
      value: { status: "unknown" },
    })
  })
})

describe("an answer that describes no refund", () => {
  it("refuses one with no id", async () => {
    answers({ status: "pending", amount: 2_500 })

    expect(await createRefund(INPUT, KEY)).toMatchObject({
      ok: false,
      status: 502,
      message: "Stripe did not describe the refund it was asked for.",
    })
  })

  it("refuses one with no amount", async () => {
    // The figure is what a merchant is told went back. A missing one filled
    // in as zero would tell them nothing had.
    answers({ id: "re_1", status: "pending" })

    expect(await createRefund(INPUT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses an amount that is not whole minor units", async () => {
    answers({ ...REFUND, amount: 25.5 })

    expect(await createRefund(INPUT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("passes Stripe's own refusal through", async () => {
    // Over-refunding is refused by Stripe as well as by us, and its words
    // are better than ours about why.
    answers(
      {
        error: {
          code: "charge_already_refunded",
          message: "Charge ch_1 has already been refunded.",
        },
      },
      400,
    )

    expect(await createRefund(INPUT, KEY)).toStrictEqual({
      ok: false,
      status: 400,
      code: "charge_already_refunded",
      message: "Charge ch_1 has already been refunded.",
    })
  })
})
