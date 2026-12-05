import type { Quote } from "@checkout-studio/types"
import { describe, expect, it } from "vitest"

import { hasExpired, signQuote, verifyQuote } from "./sign"
import type { QuoteIdentity } from "./sign"
import type { UnsignedQuote } from "./quote"

/**
 * What these protect is a price of the customer's choosing.
 *
 * A quote travels to a browser and comes back, and the only thing that stops
 * it coming back different is this. So the cases are mostly the same quote
 * altered one field at a time, and the assertion each time is that the
 * signature no longer matches — including the fields the spec's own formula
 * leaves out.
 */

const SECRET = "a-secret-of-at-least-thirty-two-characters"
const OTHER_SECRET = "a-different-secret-of-at-least-32-chars!!"

const IDENTITY: QuoteIdentity = { sessionId: "cs_1", revisionId: "rev_1" }

const NOW = new Date("2026-06-15T12:00:00.000Z")

function quoteOf(overrides: Partial<UnsignedQuote> = {}): UnsignedQuote {
  return {
    quoteId: "qt_1",
    expiresAt: "2026-06-15T12:15:00.000Z",
    currency: "GBP",
    lineItems: [
      {
        nodeId: "p1",
        kind: "product",
        label: "A product",
        quantity: 1,
        unitAmount: 10_000,
        amount: 10_000,
      },
    ],
    subtotal: 10_000,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 10_000,
    notices: [],
    ...overrides,
  }
}

function signed(overrides: Partial<UnsignedQuote> = {}): Quote {
  return signQuote(quoteOf(overrides), IDENTITY, SECRET)
}

/** The quote as signed, with one field altered the way a browser would. */
function altered(change: Partial<Quote>): Quote {
  return { ...signed(), ...change }
}

describe("signing", () => {
  it("accepts a quote that came back as it went out", () => {
    expect(verifyQuote(signed(), IDENTITY, SECRET)).toBe(true)
  })

  it("gives the same quote the same signature every time", () => {
    expect(signed().signature).toBe(signed().signature)
  })

  it("does not put the secret anywhere in the quote", () => {
    expect(JSON.stringify(signed())).not.toContain(SECRET)
  })

  it("refuses a secret short enough to guess", () => {
    expect(() => signQuote(quoteOf(), IDENTITY, "too-short")).toThrow(RangeError)
    expect(() => signQuote(quoteOf(), IDENTITY, "")).toThrow(RangeError)
  })

  it("is not affected by the order the quote's keys were built in", () => {
    const forwards = signQuote(quoteOf(), IDENTITY, SECRET)
    const backwards = signQuote(
      Object.fromEntries(Object.entries(quoteOf()).reverse()) as UnsignedQuote,
      IDENTITY,
      SECRET,
    )

    expect(backwards.signature).toBe(forwards.signature)
  })
})

describe("a quote that came back different", () => {
  it.each([
    ["the total", { total: 1 }],
    ["the subtotal", { subtotal: 1 }],
    ["the currency", { currency: "JPY" }],
    ["its own id", { quoteId: "qt_2" }],
    ["a line item's amount", { lineItems: [{ ...quoteOf().lineItems[0]!, amount: 1 }] }],
    ["the quantity on a line", { lineItems: [{ ...quoteOf().lineItems[0]!, quantity: 99 }] }],
    ["the list of lines", { lineItems: [] }],
  ])("refuses it when somebody changed %s", (_label, change) => {
    expect(verifyQuote(altered(change), IDENTITY, SECRET)).toBe(false)
  })

  it.each([
    [
      "the expiry, which the spec's formula does not cover",
      { expiresAt: "2099-01-01T00:00:00.000Z" },
    ],
    ["the discount", { discount: 5000 }],
    ["the shipping", { shipping: 5000 }],
    ["the tax", { tax: 5000 }],
  ])("refuses it when somebody changed %s", (_label, change) => {
    expect(verifyQuote(altered(change), IDENTITY, SECRET)).toBe(false)
  })

  it("refuses a signature that is simply wrong", () => {
    expect(verifyQuote(altered({ signature: "0".repeat(64) }), IDENTITY, SECRET)).toBe(false)
    expect(verifyQuote(altered({ signature: "" }), IDENTITY, SECRET)).toBe(false)
  })
})

describe("what a quote belongs to", () => {
  it("refuses one presented for another session", () => {
    expect(verifyQuote(signed(), { ...IDENTITY, sessionId: "cs_2" }, SECRET)).toBe(false)
  })

  it("refuses one priced against another revision", () => {
    expect(verifyQuote(signed(), { ...IDENTITY, revisionId: "rev_2" }, SECRET)).toBe(false)
  })

  it("refuses one signed with another secret", () => {
    expect(verifyQuote(signed(), IDENTITY, OTHER_SECRET)).toBe(false)
  })

  it("cannot be made to match by moving a character between the two", () => {
    /*
     * Joined plainly, "ab" + "c" and "a" + "bc" are the same bytes. Each part
     * is written with its length in front so they cannot be.
     */
    const left = signQuote(quoteOf(), { sessionId: "ab", revisionId: "c" }, SECRET)

    expect(verifyQuote(left, { sessionId: "a", revisionId: "bc" }, SECRET)).toBe(false)
  })
})

describe("expiry", () => {
  it("is good before its time", () => {
    expect(hasExpired(quoteOf({ expiresAt: "2026-06-15T12:15:00.000Z" }), NOW)).toBe(false)
  })

  it("is good on the stroke of it", () => {
    expect(hasExpired(quoteOf({ expiresAt: NOW.toISOString() }), NOW)).toBe(false)
  })

  it("is dead a millisecond later", () => {
    expect(hasExpired(quoteOf({ expiresAt: "2026-06-15T11:59:59.999Z" }), NOW)).toBe(true)
  })

  it("treats a date it cannot read as dead rather than immortal", () => {
    expect(hasExpired(quoteOf({ expiresAt: "the day after tomorrow" }), NOW)).toBe(true)
    expect(hasExpired(quoteOf({ expiresAt: "" }), NOW)).toBe(true)
  })

  it("is a separate question from whether the signature matches", () => {
    // An expired quote is still provably ours, which is what lets the caller
    // tell "please try again" from "something altered this".
    const old = signed({ expiresAt: "2020-01-01T00:00:00.000Z" })

    expect(verifyQuote(old, IDENTITY, SECRET)).toBe(true)
    expect(hasExpired(old, NOW)).toBe(true)
  })
})
