import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { retrieveIntent } from "./retrieve"

/**
 * Reading back the intent a customer paid against.
 *
 * The point of asking at all is that the answer is current and the event
 * is not, so most of these are about what comes back: the money that
 * actually arrived rather than the amount that was asked for, and a refusal
 * wherever Stripe says something an order cannot be built on.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const INTENT = {
  id: "pi_1",
  object: "payment_intent",
  status: "succeeded",
  amount: 12_000,
  amount_received: 10_000,
  currency: "gbp",
  metadata: { pageId: "page_1", revisionId: "rev_1", quoteId: "qt_1" },
  /** 2026-06-15T11:58:30Z, computed rather than guessed. */
  created: 1_781_524_710,
  // Expanded, so the response carries the object rather than its id.
  payment_method: { id: "pm_1", object: "payment_method", type: "card", card: { brand: "visa" } },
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
  answers(INTENT)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("asking Stripe about an intent", () => {
  it("asks about that intent", async () => {
    await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(sent().url).toBe(
      "https://api.stripe.com/v1/payment_intents/pi_1?expand[]=payment_method",
    )
  })

  it("escapes an id rather than pasting it into a path", async () => {
    // The id arrives from a webhook, and a webhook is something anybody can
    // attempt to send.
    await retrieveIntent("pi/../../tokens", ACCOUNT, KEY)

    expect(sent().url).toBe(
      "https://api.stripe.com/v1/payment_intents/pi%2F..%2F..%2Ftokens?expand[]=payment_method",
    )
  })

  it("asks on the merchant's account", async () => {
    // Direct charges put the intent there. Asked without the header, Stripe
    // looks on the platform account and says there is no such intent.
    await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect((sent().init.headers as Record<string, string>)["stripe-account"]).toBe(ACCOUNT)
  })

  it("changes nothing by asking", async () => {
    await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(sent().init.method).toBe("GET")
  })
})

describe("what comes back", () => {
  it("is what step 14 checks", async () => {
    expect(await retrieveIntent("pi_1", ACCOUNT, KEY)).toStrictEqual({
      ok: true,
      value: {
        id: "pi_1",
        status: "succeeded",
        amountReceived: 10_000,
        currency: "gbp",
        metadata: { pageId: "page_1", revisionId: "rev_1", quoteId: "qt_1" },
        createdAt: new Date("2026-06-15T11:58:30.000Z"),
        method: "card",
      },
    })
  })

  it("is the money that arrived, not the amount that was asked for", async () => {
    // A partial capture leaves the two different, and the one an order may
    // be created against is what was actually taken.
    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(outcome.ok && outcome.value.amountReceived).toBe(10_000)
  })

  it("keeps a status that is not a success", async () => {
    answers({ ...INTENT, status: "requires_action", amount_received: 0 })

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(outcome.ok && outcome.value.status).toBe("requires_action")
    expect(outcome.ok && outcome.value.amountReceived).toBe(0)
  })

  it("has no metadata when the intent carries none", async () => {
    const { metadata: _removed, ...bare } = INTENT
    answers(bare)

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(outcome.ok && outcome.value.metadata).toStrictEqual({})
  })

  it("keeps only the metadata that is text", async () => {
    // Stripe's metadata is strings. Anything else in there was not put
    // there by us, and a number where a page id belongs would be compared
    // against one.
    answers({ ...INTENT, metadata: { pageId: "page_1", attempts: 3, nested: { a: 1 } } })

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(outcome.ok && outcome.value.metadata).toStrictEqual({ pageId: "page_1" })
  })
})

describe("an answer an order cannot be built on", () => {
  it("refuses one with no amount received", async () => {
    /*
     * Not zero. Zero is a real amount that a comparison would accept as an
     * answer, and "Stripe did not tell us" has to be distinguishable from
     * "nothing was taken".
     */
    const { amount_received: _removed, ...bare } = INTENT
    answers(bare)

    expect(await retrieveIntent("pi_1", ACCOUNT, KEY)).toStrictEqual({
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not describe the payment.",
    })
  })

  it("refuses an amount that is not a whole number", async () => {
    answers({ ...INTENT, amount_received: 10_000.5 })

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })

  it("refuses an amount below zero", async () => {
    answers({ ...INTENT, amount_received: -1 })

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })

  it("refuses an amount sent as a string", async () => {
    answers({ ...INTENT, amount_received: "10000" })

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })

  it("refuses one with no status", async () => {
    const { status: _removed, ...bare } = INTENT
    answers(bare)

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })

  it("refuses one with no currency", async () => {
    answers({ ...INTENT, currency: "" })

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })

  it("refuses one with no id", async () => {
    const { id: _removed, ...bare } = INTENT
    answers(bare)

    expect((await retrieveIntent("pi_1", ACCOUNT, KEY)).ok).toBe(false)
  })
})

describe("a refusal from Stripe", () => {
  it("comes back as one, with what Stripe said", async () => {
    answers({ error: { code: "resource_missing", message: "No such payment_intent" } }, 404)

    expect(await retrieveIntent("pi_1", ACCOUNT, KEY)).toStrictEqual({
      ok: false,
      status: 404,
      code: "resource_missing",
      message: "No such payment_intent",
    })
  })
})

/**
 * How the customer actually paid.
 *
 * The `method` label on `payment_succeeded_total`. A wallet pays with a card,
 * so Stripe reports `type: "card"` and names the wallet underneath — reporting
 * the type alone would make Apple Pay and a typed-in card number the same
 * number, and whether wallets are being used is the question
 * § Payment Method Domains exists to answer.
 */
describe("how they paid", () => {
  async function methodOf(method: unknown): Promise<string | undefined> {
    answers({ ...INTENT, payment_method: method })

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    return outcome.ok ? outcome.value.method : undefined
  }

  it("is the type for a plain card", async () => {
    expect(await methodOf({ type: "card", card: { brand: "visa" } })).toBe("card")
  })

  it("is the wallet when a card was presented through one", async () => {
    expect(
      await methodOf({ type: "card", card: { brand: "visa", wallet: { type: "apple_pay" } } }),
    ).toBe("apple_pay")
  })

  it("tells Google Pay from Apple Pay", async () => {
    expect(await methodOf({ type: "card", card: { wallet: { type: "google_pay" } } })).toBe(
      "google_pay",
    )
  })

  it("is the type for a method that is not a card at all", async () => {
    expect(await methodOf({ type: "link" })).toBe("link")
  })

  /*
   * `unknown` rather than null, because this is a metric label and the absence
   * is itself a value worth seeing: a run of them means the expansion stopped
   * working, which no other signal would show.
   */
  it("is unknown when Stripe sent no method at all", async () => {
    expect(await methodOf(undefined)).toBe("unknown")
  })

  it("is unknown when the method was not expanded", async () => {
    expect(await methodOf("pm_1")).toBe("unknown")
  })

  it("is unknown when the method names no type", async () => {
    expect(await methodOf({ id: "pm_1" })).toBe("unknown")
  })

  it("falls back to the card when the wallet says nothing usable", async () => {
    expect(await methodOf({ type: "card", card: { wallet: {} } })).toBe("card")
    expect(await methodOf({ type: "card", card: { wallet: null } })).toBe("card")
    expect(await methodOf({ type: "card", card: { wallet: { type: "" } } })).toBe("card")
  })

  it("does not throw on a card that is not an object", async () => {
    expect(await methodOf({ type: "card", card: "visa" })).toBe("card")
  })
})

/**
 * When Stripe created the intent.
 *
 * The start of `payment_duration_ms`. It is in the response this call already
 * makes, which is why the measurement needs no column of ours and no second
 * round trip on the path that turns a payment into an order.
 */
describe("when the intent was made", () => {
  async function createdAtFor(created: unknown): Promise<Date | null | undefined> {
    answers({ ...INTENT, created })

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    return outcome.ok ? outcome.value.createdAt : undefined
  }

  it("comes through as the instant Stripe stamped, from seconds", async () => {
    expect(await createdAtFor(1_781_524_710)).toStrictEqual(new Date("2026-06-15T11:58:30.000Z"))
  })

  /*
   * Null rather than now. A missing stamp read as the current moment reports
   * a zero-length payment, which is the one answer that makes a slow one
   * invisible.
   */
  it("is null rather than now when Stripe sent nothing usable", async () => {
    for (const created of [undefined, 0, -1, 1.5, "1781524710", null]) {
      expect(await createdAtFor(created), String(created)).toBeNull()
    }
  })

  it("does not stop the intent being read", async () => {
    answers({ ...INTENT, created: undefined })

    const outcome = await retrieveIntent("pi_1", ACCOUNT, KEY)

    expect(outcome.ok).toBe(true)
    expect(outcome.ok && outcome.value.amountReceived).toBe(10_000)
  })
})
