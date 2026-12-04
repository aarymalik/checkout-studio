import type { TaxSettings } from "@checkout-studio/schema"
import { describe, expect, it } from "vitest"

import { taxFor } from "./tax"

/**
 * What these protect is the half of the bill that belongs to somebody else.
 *
 * The two modes are different sums rather than a sign flip, so each case
 * below appears twice, and the pair is the test: the same rate on the same
 * money has to give one answer when the price contains the tax and another
 * when it does not. Getting the two the wrong way round produces a quote that
 * adds up perfectly and is wrong about every order.
 */

function tax(
  settings: Partial<TaxSettings>,
  amounts: Partial<{ subtotal: number; discount: number; shipping: number }> = {},
): number {
  return taxFor(
    { subtotal: 0, discount: 0, shipping: 0, ...amounts },
    { rate: 2000, inclusive: false, ...settings },
  )
}

describe("tax added to the price", () => {
  it("takes the rate as hundredths of a per cent", () => {
    // Twenty per cent of £100.00.
    expect(tax({ rate: 2000 }, { subtotal: 10_000 })).toBe(2000)
    expect(tax({ rate: 500 }, { subtotal: 10_000 })).toBe(500)
    expect(tax({ rate: 1750 }, { subtotal: 10_000 })).toBe(1750)
  })

  it("charges nothing at a rate of nothing", () => {
    expect(tax({ rate: 0 }, { subtotal: 10_000 })).toBe(0)
  })
})

describe("tax already in the price", () => {
  it("takes the tax out rather than adding it on", () => {
    // £120.00 inclusive of twenty per cent is £100.00 and £20.00, not £24.00.
    expect(tax({ rate: 2000, inclusive: true }, { subtotal: 12_000 })).toBe(2000)
  })

  it("differs from the added sum by exactly the mistake it prevents", () => {
    const added = tax({ rate: 2000, inclusive: false }, { subtotal: 12_000 })
    const inside = tax({ rate: 2000, inclusive: true }, { subtotal: 12_000 })

    expect(added).toBe(2400)
    expect(inside).toBe(2000)
  })

  it("calls half of it tax when the whole price is tax", () => {
    // A rate of one hundred per cent means the price is the thing and its
    // equal again, so half of what is paid is the tax.
    expect(tax({ rate: 10_000, inclusive: true }, { subtotal: 10_000 })).toBe(5000)
  })

  it("charges nothing at a rate of nothing", () => {
    expect(tax({ rate: 0, inclusive: true }, { subtotal: 10_000 })).toBe(0)
  })
})

describe("what the tax is worked out on", () => {
  it("taxes the discounted price, not the one before the discount", () => {
    expect(tax({ rate: 2000 }, { subtotal: 10_000, discount: 2000 })).toBe(1600)
  })

  it("taxes the delivery alongside what is delivered", () => {
    expect(tax({ rate: 2000 }, { subtotal: 10_000, shipping: 500 })).toBe(2100)
  })

  it("takes all three together", () => {
    // (10000 − 2000 + 500) × 20%
    expect(tax({ rate: 2000 }, { subtotal: 10_000, discount: 2000, shipping: 500 })).toBe(1700)
  })

  it("taxes nothing when a discount cancels the order", () => {
    expect(tax({ rate: 2000 }, { subtotal: 10_000, discount: 10_000 })).toBe(0)
  })

  it("works the same way out when the price includes the tax", () => {
    // (12000 − 2400 + 600) inclusive of twenty per cent.
    expect(
      tax({ rate: 2000, inclusive: true }, { subtotal: 12_000, discount: 2400, shipping: 600 }),
    ).toBe(1700)
  })
})

describe("rounding", () => {
  it("rounds to a whole minor unit, halves away from zero", () => {
    // 1999 × 20% is 399.8.
    expect(tax({ rate: 2000 }, { subtotal: 1999 })).toBe(400)
    // 1250 × 20% is 250 exactly.
    expect(tax({ rate: 2000 }, { subtotal: 1250 })).toBe(250)
    // 101 × 5% is 5.05.
    expect(tax({ rate: 500 }, { subtotal: 101 })).toBe(5)
  })

  it("does not round to the currency's granularity, which is the total's rule", () => {
    // 19950 × 20% is 3990 — left as it is, though BHD settles in tens.
    expect(tax({ rate: 2000 }, { subtotal: 19_950 })).toBe(3990)
    expect(tax({ rate: 2000 }, { subtotal: 19_955 })).toBe(3991)
  })

  it("rounds an extraction too", () => {
    // 1999 inclusive of twenty per cent: 1999 × 2000 ÷ 12000 is 333.17.
    expect(tax({ rate: 2000, inclusive: true }, { subtotal: 1999 })).toBe(333)
  })
})

describe("a base that means a stage above went wrong", () => {
  it.each([
    ["a fraction", { subtotal: 19.99 }],
    ["a negative", { subtotal: 100, discount: 200 }],
    // A penny under nothing, which is the edge the guard is written on.
    ["a penny below nothing", { subtotal: 100, discount: 101 }],
    ["not a number", { subtotal: Number.NaN }],
    ["an infinity", { shipping: Number.POSITIVE_INFINITY }],
  ])("throws rather than tax %s", (_label, amounts) => {
    expect(() => tax({ rate: 2000 }, amounts)).toThrow(RangeError)
  })
})
