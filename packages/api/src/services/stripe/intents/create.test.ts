import type { Quote } from "@checkout-studio/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createIntent } from "./create"

/**
 * The intent a customer pays against.
 *
 * Three properties carry this. The charge is created on the merchant's
 * account and not ours, which is the whole of the direct-charges decision.
 * The amount comes from a quote this server signed. And a repeat of the
 * same request returns the first intent rather than making a second
 * authorization against somebody's card.
 */

const KEY = "sk_test_platform"

const QUOTE = {
  quoteId: "qt_1",
  signature: "sig",
  expiresAt: "2026-06-15T12:15:00.000Z",
  currency: "GBP",
  lineItems: [],
  subtotal: 10_000,
  discount: 0,
  shipping: 0,
  tax: 0,
  total: 10_000,
  notices: [],
} satisfies Quote

const INPUT = {
  quote: QUOTE,
  account: "acct_merchant",
  pageId: "page_1",
  revisionId: "rev_1",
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

function sent(): { url: string; headers: Record<string, string>; form: URLSearchParams } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return {
    url,
    headers: init.headers as Record<string, string>,
    form: new URLSearchParams(String(init.body)),
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  answers({ id: "pi_1", client_secret: "pi_1_secret_abc", status: "requires_payment_method" })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("whose charge it is", () => {
  it("creates it on the merchant's account, not the platform's", async () => {
    await createIntent(INPUT, KEY)

    // The whole of direct charges is this header.
    expect(sent().headers["stripe-account"]).toBe("acct_merchant")
  })

  it("authenticates as the platform, which is the only key we hold", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().headers["authorization"]).toBe("Bearer sk_test_platform")
  })
})

describe("what it charges", () => {
  it("takes the amount from the quote, in minor units", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().form.get("amount")).toBe("10000")
  })

  it("charges the total, not the subtotal", async () => {
    await createIntent(
      { ...INPUT, quote: { ...QUOTE, subtotal: 10_000, shipping: 399, total: 10_399 } },
      KEY,
    )

    expect(sent().form.get("amount")).toBe("10399")
  })

  it("sends the currency as Stripe spells it", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().form.get("currency")).toBe("gbp")
  })

  it("lets the merchant's own dashboard decide the payment methods", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().form.get("automatic_payment_methods[enabled]")).toBe("true")
  })
})

describe("what a dispute will need", () => {
  it("records the page, the revision and the quote", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().form.get("metadata[pageId]")).toBe("page_1")
    expect(sent().form.get("metadata[revisionId]")).toBe("rev_1")
    expect(sent().form.get("metadata[quoteId]")).toBe("qt_1")
  })
})

describe("pressing pay twice", () => {
  it("is idempotent on the quote, so a second press is the same intent", async () => {
    await createIntent(INPUT, KEY)

    expect(sent().headers["idempotency-key"]).toBe("qt_1")
  })

  it("uses a different key for a different quote", async () => {
    await createIntent(INPUT, KEY)
    const first = sent().headers["idempotency-key"]

    await createIntent({ ...INPUT, quote: { ...QUOTE, quoteId: "qt_2" } }, KEY)

    expect(sent().headers["idempotency-key"]).not.toBe(first)
  })
})

describe("what comes back", () => {
  it("is the client secret, the id and the status, and nothing else", async () => {
    answers({
      id: "pi_1",
      client_secret: "pi_1_secret_abc",
      status: "requires_payment_method",
      customer: "cus_1",
      charges: { data: [{ id: "ch_1" }] },
      latest_charge: "ch_1",
    })

    const result = await createIntent(INPUT, KEY)

    expect(result).toStrictEqual({
      ok: true,
      value: { id: "pi_1", clientSecret: "pi_1_secret_abc", status: "requires_payment_method" },
    })
    expect(JSON.stringify(result)).not.toContain("cus_1")
    expect(JSON.stringify(result)).not.toContain("ch_1")
  })

  it("refuses an answer with nothing to pay against", async () => {
    // Returned with empty strings, this reaches the browser as a Payment
    // Element that silently never mounts.
    answers({ id: "pi_1", status: "requires_payment_method" })

    expect(await createIntent(INPUT, KEY)).toMatchObject({
      ok: false,
      message: "Stripe did not return an intent that can be paid.",
    })
  })

  it("refuses an answer with no id", async () => {
    answers({ client_secret: "pi_1_secret_abc" })

    expect(await createIntent(INPUT, KEY)).toMatchObject({ ok: false })
  })

  it("survives an answer with no status", async () => {
    answers({ id: "pi_1", client_secret: "pi_1_secret_abc" })

    expect(await createIntent(INPUT, KEY)).toMatchObject({
      ok: true,
      value: { status: "unknown" },
    })
  })

  it("passes a refusal through, which a disconnected account is", async () => {
    answers({ error: { code: "account_invalid", message: "No such account." } }, 403)

    expect(await createIntent(INPUT, KEY)).toMatchObject({ ok: false, code: "account_invalid" })
  })
})
