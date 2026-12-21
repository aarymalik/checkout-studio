import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { retrieveCharge } from "./retrieve"

/**
 * Reading back a charge, to find out what has come back out of it.
 *
 * The point of asking at all is that the answer is current and the event is
 * not, so most of these are about what comes back: a running refund total
 * that can legitimately be zero, the payment it settled, and a refusal
 * wherever Stripe says something an order cannot be written from.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const CHARGE = {
  id: "ch_1",
  object: "charge",
  payment_intent: "pi_1",
  amount: 10_000,
  amount_refunded: 2_500,
  currency: "gbp",
  refunded: false,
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

function sent(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return { url, init }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  answers(CHARGE)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("asking Stripe about a charge", () => {
  it("asks about that charge", async () => {
    await retrieveCharge("ch_1", ACCOUNT, KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/charges/ch_1")
  })

  it("escapes an id rather than pasting it into a path", async () => {
    // The id arrives from a webhook, and a webhook is something anybody can
    // attempt to send.
    await retrieveCharge("ch/../../tokens", ACCOUNT, KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/charges/ch%2F..%2F..%2Ftokens")
  })

  it("asks on the merchant's account, where a direct charge lives", async () => {
    await retrieveCharge("ch_1", ACCOUNT, KEY)

    const headers = sent().init.headers as Record<string, string>

    expect(headers["stripe-account"]).toBe(ACCOUNT)
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`)
  })

  it("asks rather than writes", async () => {
    // Stripe reads a POST to a charge as an update, which is refused on one
    // that has been refunded.
    await retrieveCharge("ch_1", ACCOUNT, KEY)

    expect(sent().init.method).toBe("GET")
    expect(sent().init.body).toBeUndefined()
  })

  it("reports what has come back and what it came out of", async () => {
    const result = await retrieveCharge("ch_1", ACCOUNT, KEY)

    expect(result).toStrictEqual({
      ok: true,
      value: {
        id: "ch_1",
        paymentIntentId: "pi_1",
        amountRefunded: 2_500,
        currency: "gbp",
      },
    })
  })

  it("reads nothing refunded as a real answer", async () => {
    // A refund that was itself reversed leaves a charge at zero, and that
    // is a figure an order can be written from.
    answers({ ...CHARGE, amount_refunded: 0 })

    const result = await retrieveCharge("ch_1", ACCOUNT, KEY)

    expect(result).toStrictEqual({
      ok: true,
      value: { id: "ch_1", paymentIntentId: "pi_1", amountRefunded: 0, currency: "gbp" },
    })
  })

  it("does not read what was charged as what came back", async () => {
    answers({ ...CHARGE, amount: 99_999, amount_refunded: 2_500 })

    const result = await retrieveCharge("ch_1", ACCOUNT, KEY)

    expect(result).toMatchObject({ ok: true, value: { amountRefunded: 2_500 } })
  })

  it("answers with no payment for a charge that settled none", async () => {
    /*
     * Not a fault. A charge made without an intent is one of the merchant's
     * own, on an account that is theirs to use, and there is no order of
     * ours behind it.
     */
    answers({ ...CHARGE, payment_intent: null })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { paymentIntentId: null },
    })
  })

  it("answers with no payment when the id was expanded into an object", async () => {
    // Nothing here asks Stripe to expand it, so an object is not an id we
    // can key an order on and is not read as one.
    answers({ ...CHARGE, payment_intent: { id: "pi_1" } })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { paymentIntentId: null },
    })
  })
})

describe("an answer no refund can be written from", () => {
  it("refuses one with no refunded figure", async () => {
    // The figure goes straight onto an order. A missing one filled in as
    // zero would read as "nothing has come back" rather than "Stripe did
    // not say".
    answers({ id: "ch_1", currency: "gbp" })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({
      ok: false,
      status: 502,
      message: "Stripe did not describe the charge.",
    })
  })

  it("refuses a refunded figure that is not whole minor units", async () => {
    answers({ ...CHARGE, amount_refunded: 25.5 })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses a negative one", async () => {
    answers({ ...CHARGE, amount_refunded: -2_500 })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses one with no id", async () => {
    answers({ ...CHARGE, id: "" })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses one with no currency", async () => {
    answers({ ...CHARGE, currency: null })

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("passes Stripe's own refusal through", async () => {
    answers({ error: { code: "resource_missing", message: "No such charge: ch_1" } }, 404)

    expect(await retrieveCharge("ch_1", ACCOUNT, KEY)).toStrictEqual({
      ok: false,
      status: 404,
      code: "resource_missing",
      message: "No such charge: ch_1",
    })
  })
})
