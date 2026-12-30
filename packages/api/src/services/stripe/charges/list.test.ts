import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { listCharges } from "./list"
import type { ChargeWindow } from "./list"

/**
 * Every charge Stripe took on one account during one window.
 *
 * The first paginated read here, so most of these are about the walk: that
 * every page is collected, that the cursor is Stripe's own last row, and
 * that running out of pages says so rather than handing back part of an
 * account as though it were all of it. The rest is what a charge has to say
 * before it can be compared against money we recorded.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const WINDOW: ChargeWindow = {
  start: new Date("2026-06-15T11:00:00.000Z"),
  end: new Date("2026-06-15T12:00:00.000Z"),
}

interface Row {
  id: string
  object: string
  payment_intent: string | null
  amount: number
  amount_refunded: number
  currency: string
  created: number
  status: string
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "ch_1",
    object: "charge",
    payment_intent: "pi_1",
    amount: 10_000,
    amount_refunded: 0,
    currency: "gbp",
    created: 1_781_521_300,
    status: "succeeded",
    ...overrides,
  }
}

const fetchMock = vi.fn()

/** One page, with nothing after it. */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

/** A page per call, in order, each a fresh Response. */
function answersInTurn(...pages: unknown[]): void {
  let next = 0

  fetchMock.mockImplementation(() => {
    const body = pages[Math.min(next, pages.length - 1)]
    next += 1

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  })
}

function urls(): string[] {
  return fetchMock.mock.calls.map((call) => (call as [string, RequestInit])[0])
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  answers({ object: "list", data: [row()], has_more: false })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("asking for the window", () => {
  it("reads rather than writes", async () => {
    // A retrieval sent as a POST is an update with no fields: the write path,
    // the write rate limit, and refused outright on some objects.
    await listCharges(WINDOW, ACCOUNT, KEY)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect(init.method).toBe("GET")
    expect(init.body).toBeUndefined()
  })

  it("asks on the merchant's account", async () => {
    /*
     * Direct charges live there. Without the header Stripe lists the
     * platform's own and says the window was empty, which reads as "this
     * merchant took no money" — wrong in the most dangerous direction.
     */
    await listCharges(WINDOW, ACCOUNT, KEY)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string>

    expect(headers["stripe-account"]).toBe(ACCOUNT)
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`)
  })

  it("asks for the window half open, in Stripe's seconds", async () => {
    // `end` excluded, so consecutive windows neither overlap nor leave a gap
    // — one charge counted twice is a discrepancy nobody can explain.
    await listCharges(WINDOW, ACCOUNT, KEY)

    const asked = new URL(urls()[0] ?? "")

    expect(asked.searchParams.get("created[gte]")).toBe("1781521200")
    expect(asked.searchParams.get("created[lt]")).toBe("1781524800")
  })

  it("asks for as much as Stripe will give at once", async () => {
    await listCharges(WINDOW, ACCOUNT, KEY)

    expect(new URL(urls()[0] ?? "").searchParams.get("limit")).toBe("100")
  })

  it("starts without a cursor", async () => {
    await listCharges(WINDOW, ACCOUNT, KEY)

    expect(new URL(urls()[0] ?? "").searchParams.has("starting_after")).toBe(false)
  })
})

describe("walking the pages", () => {
  it("stops when Stripe says there is no more", async () => {
    await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("collects every page", async () => {
    answersInTurn(
      { object: "list", data: [row({ id: "ch_3" }), row({ id: "ch_2" })], has_more: true },
      { object: "list", data: [row({ id: "ch_1" })], has_more: false },
    )

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges.map((charge) => charge.id)).toStrictEqual([
      "ch_1",
      "ch_2",
      "ch_3",
    ])
  })

  it("carries on from Stripe's own last row", async () => {
    // The cursor is the last row as Stripe sent it, not as we reordered it.
    answersInTurn(
      { object: "list", data: [row({ id: "ch_3" }), row({ id: "ch_2" })], has_more: true },
      { object: "list", data: [row({ id: "ch_1" })], has_more: false },
    )

    await listCharges(WINDOW, ACCOUNT, KEY)

    expect(new URL(urls()[1] ?? "").searchParams.get("starting_after")).toBe("ch_2")
  })

  it("hands them back oldest first", async () => {
    // Stripe lists newest first. Reversed once here rather than sorted by
    // whoever asks.
    answers({
      object: "list",
      data: [
        row({ id: "ch_new", created: 1_781_523_700 }),
        row({ id: "ch_old", created: 1_781_521_300 }),
      ],
      has_more: false,
    })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges.map((charge) => charge.id)).toStrictEqual([
      "ch_old",
      "ch_new",
    ])
  })

  it("does not loop on an empty page that claims there is more", async () => {
    // No cursor to carry on from. Ending the walk beats asking the same
    // question for ever.
    answers({ object: "list", data: [], has_more: true })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.ok && result.value).toStrictEqual({ charges: [], truncated: false })
  })

  it("stops when a page does not say whether there is more", async () => {
    /*
     * Read as "no more", not as "keep asking". A page missing the field is
     * something other than Stripe answering — a proxy, a trimmed body — and
     * the alternative is fifty requests to find that out.
     */
    answers({ object: "list", data: [row()] })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.ok && result.value.truncated).toBe(false)
  })

  it("stops when a page says something other than true or false", async () => {
    answers({ object: "list", data: [row()], has_more: "yes" })

    await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("says so when it runs out of pages", async () => {
    /*
     * The flag is the listing's own word that it is not usable for
     * comparison. Every order behind a charge that was not read looks like
     * an order with no charge, which the spec sends to on-call.
     */
    answers({ object: "list", data: [row()], has_more: true })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(50)
    expect(result.ok && result.value.truncated).toBe(true)
  })

  it("still hands back what it read when it gave up", async () => {
    // Not usable for comparison, but a count of what was seen is what tells
    // somebody how far past the budget this account is.
    answers({ object: "list", data: [row()], has_more: true })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges).toHaveLength(50)
  })

  it("does not call a complete listing truncated", async () => {
    answersInTurn(
      { object: "list", data: [row({ id: "ch_2" })], has_more: true },
      { object: "list", data: [row({ id: "ch_1" })], has_more: false },
    )

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.truncated).toBe(false)
  })
})

describe("what comes back", () => {
  it("reads everything the comparison needs", async () => {
    answers({
      object: "list",
      data: [
        row({
          id: "ch_1",
          payment_intent: "pi_1",
          amount: 10_000,
          amount_refunded: 2_500,
          currency: "gbp",
          created: 1_781_521_300,
        }),
      ],
      has_more: false,
    })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges[0]).toStrictEqual({
      id: "ch_1",
      paymentIntentId: "pi_1",
      amount: 10_000,
      amountRefunded: 2_500,
      currency: "gbp",
      createdAt: new Date("2026-06-15T11:01:40.000Z"),
    })
  })

  it("keeps a charge with nothing refunded", async () => {
    // Zero is the ordinary case, and a figure that can legitimately be zero
    // is the reason it is read rather than inferred.
    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges[0]?.amountRefunded).toBe(0)
  })

  it("keeps one of the merchant's own charges, with no payment behind it", async () => {
    // Taken some other way on an account that is theirs to use. Null is an
    // answer, and the comparison has to know not to look for an order.
    answers({ object: "list", data: [row({ payment_intent: null })], has_more: false })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges[0]?.paymentIntentId).toBeNull()
  })

  it("drops a charge that did not succeed", async () => {
    // Stripe will not filter by status, so the window is read whole and the
    // failed ones are dropped here. A declined card is not an orphan charge.
    answers({
      object: "list",
      data: [row({ id: "ch_failed", status: "failed" }), row({ id: "ch_ok" })],
      has_more: false,
    })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges.map((charge) => charge.id)).toStrictEqual(["ch_ok"])
  })

  it("drops one that is still pending", async () => {
    answers({ object: "list", data: [row({ status: "pending" })], has_more: false })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges).toStrictEqual([])
  })

  it("spends the page budget on charges that will be dropped", async () => {
    /*
     * Worth pinning, because it is surprising: the budget is all of an
     * account's charges, not the ones that get compared. An account with a
     * card problem spends it faster than its order count suggests.
     */
    answers({ object: "list", data: [row({ status: "failed" })], has_more: true })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(fetchMock).toHaveBeenCalledTimes(50)
    expect(result.ok && result.value).toStrictEqual({ charges: [], truncated: true })
  })
})

describe("what it refuses", () => {
  it("refuses a 200 that is not a list", async () => {
    // Read as an empty window, this would say the merchant took no money.
    answers({ object: "charge", id: "ch_1" })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result).toStrictEqual({
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not send a list.",
    })
  })

  for (const [field, value] of [
    ["id", ""],
    ["amount", -1],
    ["amount_refunded", 1.5],
    ["currency", ""],
    ["created", 0],
  ] as const) {
    it(`refuses a charge whose ${field} cannot be read`, async () => {
      /*
       * A refusal rather than a figure filled in. These are compared against
       * money we have recorded, and a zero standing for "Stripe did not say"
       * would read as a charge that took nothing.
       */
      answers({ object: "list", data: [row({ [field]: value })], has_more: false })

      const result = await listCharges(WINDOW, ACCOUNT, KEY)

      expect(result).toStrictEqual({
        ok: false,
        status: 502,
        code: null,
        message: "Stripe did not describe a charge.",
      })
    })
  }

  it("does not look at a charge it was going to drop", async () => {
    // The status is read first, so a failed charge Stripe described oddly
    // does not fail a whole account's reconciliation.
    answers({
      object: "list",
      data: [row({ id: "", status: "failed" }), row({ id: "ch_ok" })],
      has_more: false,
    })

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok && result.value.charges.map((charge) => charge.id)).toStrictEqual(["ch_ok"])
  })

  it("passes Stripe's own refusal back", async () => {
    answers({ error: { code: "account_invalid", message: "No such account." } }, 403)

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result).toStrictEqual({
      ok: false,
      status: 403,
      code: "account_invalid",
      message: "No such account.",
    })
  })

  it("stops walking as soon as a page is refused", async () => {
    answersInTurn(
      { object: "list", data: [row()], has_more: true },
      { error: { code: "rate_limit" } },
    )

    const result = await listCharges(WINDOW, ACCOUNT, KEY)

    expect(result.ok).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
