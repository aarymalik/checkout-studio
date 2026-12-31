import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { attributeCharges } from "./attribute"
import type { UnmatchedCharge } from "./compare"

/**
 * Whose payment a charge with no order of ours was.
 *
 * The question the two listings cannot settle, and the one the spec cares
 * most about. Most of these are about the two ways of being wrong: calling a
 * merchant's own payment an orphan, which pages on-call hourly until nobody
 * reads the alert, and calling ours a merchant's, which is the record we are
 * supposed to be missing.
 *
 * The real `retrieveIntent` runs throughout — only `fetch` is stubbed — so
 * what is tested is what Stripe's answers actually produce.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

function unmatched(overrides: Partial<UnmatchedCharge> = {}): UnmatchedCharge {
  return {
    id: "ch_1",
    paymentIntentId: "pi_1",
    amount: 10_000,
    amountRefunded: 0,
    currency: "gbp",
    createdAt: new Date("2026-06-15T11:30:00.000Z"),
    ...overrides,
  }
}

function intent(metadata: Record<string, string>): unknown {
  return {
    id: "pi_1",
    object: "payment_intent",
    status: "succeeded",
    amount_received: 10_000,
    currency: "gbp",
    metadata,
  }
}

const fetchMock = vi.fn()

function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

/** An answer per call, in order, the last repeating. */
function answersInTurn(...bodies: { body: unknown; status?: number }[]): void {
  let next = 0

  fetchMock.mockImplementation(() => {
    const answer = bodies[Math.min(next, bodies.length - 1)]

    next += 1

    return new Response(JSON.stringify(answer?.body), {
      status: answer?.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  answers(intent({ pageId: "page_1", revisionId: "rev_1", quoteId: "q_1" }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a charge that was ours", () => {
  it("reports an orphan charge", async () => {
    const result = await attributeCharges([unmatched()], ACCOUNT, KEY)

    expect(result).toStrictEqual({
      orphans: [
        {
          kind: "orphan_charge",
          stripeChargeId: "ch_1",
          stripeAmount: 10_000,
          currency: "gbp",
        },
      ],
      unreadable: null,
    })
  })

  /*
   * An orphan has no order of ours by definition, so there is no id to name
   * and no figure of ours to compare. A row claiming either would be making
   * something up about the record we are reporting the absence of.
   */
  it("names no order and no recorded amount, because there are none", async () => {
    const [found] = (await attributeCharges([unmatched()], ACCOUNT, KEY)).orphans

    expect(found).not.toHaveProperty("orderId")
    expect(found).not.toHaveProperty("recordedAmount")
  })

  it("reports Stripe's own currency, since ours is what is missing", async () => {
    const result = await attributeCharges([unmatched({ currency: "usd" })], ACCOUNT, KEY)

    expect(result.orphans[0]?.currency).toBe("usd")
  })

  it("reports what was charged, not what was refunded against it", async () => {
    const result = await attributeCharges(
      [unmatched({ amount: 7_500, amountRefunded: 2_500 })],
      ACCOUNT,
      KEY,
    )

    expect(result.orphans[0]?.stripeAmount).toBe(7_500)
  })

  it("asks about each charge and reports each one", async () => {
    const result = await attributeCharges(
      [
        unmatched({ id: "ch_a", paymentIntentId: "pi_a" }),
        unmatched({ id: "ch_b", paymentIntentId: "pi_b" }),
      ],
      ACCOUNT,
      KEY,
    )

    expect(result.orphans.map((found) => found.stripeChargeId)).toStrictEqual(["ch_a", "ch_b"])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe("a charge that was the merchant's own", () => {
  it("says nothing about an intent carrying no page of ours", async () => {
    answers(intent({}))

    expect(await attributeCharges([unmatched()], ACCOUNT, KEY)).toStrictEqual({
      orphans: [],
      unreadable: null,
    })
  })

  /*
   * An empty string is not a page id. Stripe will store one, and a presence
   * check that accepted it would report an orphan for a payment that names
   * nothing.
   */
  it("says nothing about an intent whose page is an empty string", async () => {
    answers(intent({ pageId: "" }))

    expect((await attributeCharges([unmatched()], ACCOUNT, KEY)).orphans).toStrictEqual([])
  })

  it("is not fooled by other metadata the merchant happens to set", async () => {
    answers(intent({ orderId: "their_own", customer_reference: "page_1" }))

    expect((await attributeCharges([unmatched()], ACCOUNT, KEY)).orphans).toStrictEqual([])
  })

  it("sorts a window holding both", async () => {
    answersInTurn(
      { body: intent({ pageId: "page_1" }) },
      { body: intent({}) },
      { body: intent({ pageId: "page_2" }) },
    )

    const result = await attributeCharges(
      [
        unmatched({ id: "ch_ours", paymentIntentId: "pi_ours" }),
        unmatched({ id: "ch_theirs", paymentIntentId: "pi_theirs" }),
        unmatched({ id: "ch_ours_too", paymentIntentId: "pi_ours_too" }),
      ],
      ACCOUNT,
      KEY,
    )

    expect(result.orphans.map((found) => found.stripeChargeId)).toStrictEqual([
      "ch_ours",
      "ch_ours_too",
    ])
    expect(result.unreadable).toBeNull()
  })
})

describe("asking Stripe", () => {
  it("asks the merchant's account, where the intent lives", async () => {
    await attributeCharges([unmatched()], ACCOUNT, KEY)

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string>

    expect(headers["stripe-account"]).toBe(ACCOUNT)
  })

  it("asks for the intent the charge named", async () => {
    await attributeCharges([unmatched({ paymentIntentId: "pi_particular" })], ACCOUNT, KEY)

    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toContain("pi_particular")
  })

  it("asks nothing at all when there is nothing unmatched", async () => {
    expect(await attributeCharges([], ACCOUNT, KEY)).toStrictEqual({
      orphans: [],
      unreadable: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("an intent Stripe would not describe", () => {
  it("stops, and says which payment it stopped on", async () => {
    answers({ error: { message: "No such payment intent" } }, 404)

    const result = await attributeCharges([unmatched({ paymentIntentId: "pi_bad" })], ACCOUNT, KEY)

    expect(result.orphans).toStrictEqual([])
    expect(result.unreadable).toContain("pi_bad")
  })

  it("says what Stripe said, so the report names the reason", async () => {
    answers({ error: { message: "No such payment intent" } }, 404)

    const result = await attributeCharges([unmatched()], ACCOUNT, KEY)

    expect(result.unreadable).toContain("No such payment intent")
  })

  /*
   * A charge already established as ours and unrecorded does not become less
   * true because the next one could not be read. The run is failed and the
   * report holds both, which is what `record` takes a reason and
   * discrepancies together for.
   */
  it("keeps the orphans it had already established", async () => {
    answersInTurn(
      { body: intent({ pageId: "page_1" }) },
      { body: { error: { message: "Gone" } }, status: 404 },
    )

    const result = await attributeCharges(
      [
        unmatched({ id: "ch_found", paymentIntentId: "pi_found" }),
        unmatched({ id: "ch_unreadable", paymentIntentId: "pi_unreadable" }),
      ],
      ACCOUNT,
      KEY,
    )

    expect(result.orphans.map((found) => found.stripeChargeId)).toStrictEqual(["ch_found"])
    expect(result.unreadable).toContain("pi_unreadable")
  })

  /*
   * A failure is far likelier to be the connection than the charge, so the
   * calls after it would fail the same way inside a report already labelled
   * incomplete.
   */
  it("does not go on to the charges after it", async () => {
    answers({ error: { message: "Gone" } }, 403)

    await attributeCharges(
      [
        unmatched({ id: "ch_a", paymentIntentId: "pi_a" }),
        unmatched({ id: "ch_b", paymentIntentId: "pi_b" }),
        unmatched({ id: "ch_c", paymentIntentId: "pi_c" }),
      ],
      ACCOUNT,
      KEY,
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("stops on a 200 that does not describe a payment", async () => {
    answers({ id: "pi_1", object: "payment_intent" })

    const result = await attributeCharges([unmatched()], ACCOUNT, KEY)

    expect(result.unreadable).toContain("Stripe did not describe the payment.")
  })
})

/*
 * `stripeCall` throws on a 5xx, a timeout and a refused connection rather
 * than returning a refusal, so Stripe being down is not something this
 * function reports — it is something it lets past, for the caller to record
 * a failed run from as it already does for anything else that throws
 * mid-run. Swallowing it into `unreadable` would be the more comfortable
 * thing to do and would hide an outage inside a per-charge reason.
 */
describe("Stripe being unreachable", () => {
  it("is not reported, it is raised", async () => {
    answers({ error: { message: "Bad gateway" } }, 502)

    await expect(attributeCharges([unmatched()], ACCOUNT, KEY)).rejects.toThrow()
  })

  it("does not keep asking about the rest of the window", async () => {
    answers({ error: { message: "Bad gateway" } }, 502)

    await expect(
      attributeCharges(
        [unmatched({ paymentIntentId: "pi_a" }), unmatched({ paymentIntentId: "pi_b" })],
        ACCOUNT,
        KEY,
      ),
    ).rejects.toThrow()

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("an account with more unmatched charges than one window will ask about", () => {
  function many(count: number): UnmatchedCharge[] {
    return Array.from({ length: count }, (_, index) =>
      unmatched({ id: `ch_${String(index)}`, paymentIntentId: `pi_${String(index)}` }),
    )
  }

  it("asks about nothing and says why", async () => {
    const result = await attributeCharges(many(201), ACCOUNT, KEY)

    expect(result.orphans).toStrictEqual([])
    expect(result.unreadable).toContain("201")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  /*
   * The ceiling itself is asked about. Refusing at exactly the limit would
   * fail a run that could have been completed, and the figure is a budget
   * rather than a symptom threshold.
   */
  it("asks about exactly the ceiling", async () => {
    const result = await attributeCharges(many(200), ACCOUNT, KEY)

    expect(result.unreadable).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(200)
  })
})
