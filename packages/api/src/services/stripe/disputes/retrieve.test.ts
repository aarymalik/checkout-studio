import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { retrieveDispute } from "./retrieve"

/**
 * Reading back a dispute, to find out where it has got to.
 *
 * The point of asking at all is that the answer is current and the event is
 * not, so most of these are about what comes back: Stripe's own word for
 * where the dispute stands, the payment it is against, and a refusal
 * wherever Stripe says something an order cannot be written from.
 */

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const DISPUTE = {
  id: "dp_1",
  object: "dispute",
  charge: "ch_1",
  payment_intent: "pi_1",
  amount: 10_000,
  currency: "gbp",
  reason: "fraudulent",
  status: "needs_response",
  evidence_details: { due_by: 1_798_761_540, has_evidence: false, past_due: false },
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
  answers(DISPUTE)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("asking Stripe about a dispute", () => {
  it("asks about that dispute", async () => {
    await retrieveDispute("dp_1", ACCOUNT, KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/disputes/dp_1")
  })

  it("escapes an id rather than pasting it into a path", async () => {
    // The id arrives from a webhook, and a webhook is something anybody can
    // attempt to send.
    await retrieveDispute("dp/../../tokens", ACCOUNT, KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/disputes/dp%2F..%2F..%2Ftokens")
  })

  it("asks on the merchant's account, where a direct charge is disputed", async () => {
    await retrieveDispute("dp_1", ACCOUNT, KEY)

    const headers = sent().init.headers as Record<string, string>

    expect(headers["stripe-account"]).toBe(ACCOUNT)
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`)
  })

  it("asks rather than writes", async () => {
    // Stripe reads a POST to a dispute as evidence being submitted, which
    // is the merchant's to do from their own dashboard.
    await retrieveDispute("dp_1", ACCOUNT, KEY)

    expect(sent().init.method).toBe("GET")
    expect(sent().init.body).toBeUndefined()
  })

  it("reports where the dispute stands and what it is against", async () => {
    const result = await retrieveDispute("dp_1", ACCOUNT, KEY)

    expect(result).toStrictEqual({
      ok: true,
      value: {
        id: "dp_1",
        paymentIntentId: "pi_1",
        status: "needs_response",
        reason: "fraudulent",
        evidenceDueBy: new Date("2026-12-31T23:59:00.000Z"),
      },
    })
  })

  it("gives the status back as Stripe writes it", async () => {
    // Seven of Stripe's statuses map onto four of an order's, and which is
    // which is the handler's decision rather than this request's.
    answers({ ...DISPUTE, status: "warning_closed" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { status: "warning_closed" },
    })
  })

  it("reports a dispute that has closed as closed, however it was asked for", async () => {
    // The whole reason for asking: a `created` redelivered after the
    // dispute was lost gets the answer as it is now.
    answers({ ...DISPUTE, status: "lost" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { status: "lost" },
    })
  })

  it("answers with no payment for a dispute against a charge that settled none", async () => {
    /*
     * Not a fault. A charge made without an intent is one of the
     * merchant's own, on an account that is theirs to use, and there is no
     * order of ours behind it.
     */
    answers({ ...DISPUTE, payment_intent: null })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { paymentIntentId: null },
    })
  })

  it("answers with no payment when the id was expanded into an object", async () => {
    // Nothing here asks Stripe to expand it, so an object is not an id we
    // can key an order on and is not read as one.
    answers({ ...DISPUTE, payment_intent: { id: "pi_1" } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { paymentIntentId: null },
    })
  })

  it("does not read the charge as the payment", async () => {
    answers({ ...DISPUTE, charge: "ch_other", payment_intent: "pi_1" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { paymentIntentId: "pi_1" },
    })
  })
})

describe("the deadline and the reason", () => {
  it("reads the evidence deadline as a moment", async () => {
    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: new Date("2026-12-31T23:59:00.000Z") },
    })
  })

  it("reads whole seconds, not milliseconds", async () => {
    // Stripe counts in seconds. Read as milliseconds this would land in
    // 1970 and the notice would say a chargeback was already past due.
    answers({ ...DISPUTE, evidence_details: { due_by: 1_798_761_540 } })

    const result = await retrieveDispute("dp_1", ACCOUNT, KEY)

    expect(result).toMatchObject({ ok: true })
    expect(result.ok && result.value.evidenceDueBy?.getUTCFullYear()).toBe(2026)
  })

  it("answers with no deadline when Stripe gave none", async () => {
    // An inquiry can have none, and the notice then promises no date.
    answers({ ...DISPUTE, evidence_details: { due_by: null } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline when there is no evidence block at all", async () => {
    const { evidence_details: _omitted, ...withoutDetails } = DISPUTE

    answers(withoutDetails)

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline rather than refusing a figure it cannot read", async () => {
    /*
     * Unlike the status and the reason, nothing is written or said wrongly
     * by a missing deadline — the notice simply promises no date. A wrong
     * one would be worse than none.
     */
    answers({ ...DISPUTE, evidence_details: { due_by: "soon" } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline for a figure written as words", async () => {
    // A numeric string would otherwise multiply into a plausible date.
    answers({ ...DISPUTE, evidence_details: { due_by: "1798761540" } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline for a flag where a time should be", async () => {
    answers({ ...DISPUTE, evidence_details: { due_by: true } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline for a zero rather than a date in 1970", async () => {
    answers({ ...DISPUTE, evidence_details: { due_by: 0 } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("answers with no deadline for a figure a date cannot hold", async () => {
    answers({ ...DISPUTE, evidence_details: { due_by: 9e300 } })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { evidenceDueBy: null },
    })
  })

  it("gives the bank's reason back as Stripe writes it", async () => {
    answers({ ...DISPUTE, reason: "product_not_received" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: true,
      value: { reason: "product_not_received" },
    })
  })
})

describe("an answer no dispute can be written from", () => {
  it("refuses one with no status", async () => {
    // The status decides what is written onto an order, and there is no
    // value that safely stands for "Stripe did not say".
    answers({ id: "dp_1", payment_intent: "pi_1", reason: "fraudulent" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: false,
      status: 502,
      message: "Stripe did not describe the dispute.",
    })
  })

  it("refuses an empty status rather than reading it as one", async () => {
    answers({ ...DISPUTE, status: "" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses a status that is not a word at all", async () => {
    answers({ ...DISPUTE, status: 3 })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses one with no id", async () => {
    answers({ ...DISPUTE, id: "" })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({ ok: false, status: 502 })
  })

  it("refuses one with no reason", async () => {
    /*
     * Stripe always sends one, so a 200 without it is not a dispute Stripe
     * is describing — and a word invented here would go into what a
     * merchant is told about their own money.
     */
    answers({ ...DISPUTE, reason: null })

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toMatchObject({
      ok: false,
      status: 502,
      message: "Stripe did not describe the dispute.",
    })
  })

  it("passes Stripe's own refusal through", async () => {
    answers({ error: { code: "resource_missing", message: "No such dispute: dp_1" } }, 404)

    expect(await retrieveDispute("dp_1", ACCOUNT, KEY)).toStrictEqual({
      ok: false,
      status: 404,
      code: "resource_missing",
      message: "No such dispute: dp_1",
    })
  })
})
