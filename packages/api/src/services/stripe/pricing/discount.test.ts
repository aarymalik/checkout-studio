import { describe, expect, it } from "vitest"

import { applyCoupon } from "./discount"
import type { CouponRecord, DiscountResult } from "./discount"
import type { PricedLines } from "./lines"

/**
 * What these protect is a discount nobody authorised.
 *
 * Each rule below is one a merchant set and a customer cannot see, so the
 * tests are mostly pairs: the cart that just satisfies a rule and the one
 * that just misses it. The boundaries are where a coupon is worth money.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

function lineOf(nodeId: string, amount: number): PricedLines["lineItems"][number] {
  return { nodeId, kind: "product", label: nodeId, quantity: 1, unitAmount: amount, amount }
}

function linesOf(
  amounts: Readonly<Record<string, number>> = { p1: 1999 },
  currency = "GBP",
): PricedLines {
  const lineItems = Object.entries(amounts).map(([nodeId, amount]) => lineOf(nodeId, amount))

  return {
    currency,
    lineItems,
    subtotal: lineItems.reduce((sum, line) => sum + line.amount, 0),
  }
}

function couponOf(overrides: Partial<CouponRecord> = {}): CouponRecord {
  return {
    code: "SAVE10",
    type: "percent",
    value: 1000,
    currency: null,
    minimumAmount: null,
    appliesToNodeIds: [],
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    active: true,
    ...overrides,
  }
}

function apply(coupon: Partial<CouponRecord>, lines = linesOf(), redemptions = 0): DiscountResult {
  return applyCoupon(lines, couponOf(coupon), { redemptions, now: NOW })
}

function amountOf(result: DiscountResult): number {
  if (!result.ok) throw new Error(`expected a discount, got: ${result.reason}`)
  return result.discount.amount
}

function refusal(result: DiscountResult): { message: string; reason: string; code?: string } {
  if (result.ok) throw new Error("expected a refusal")
  return {
    message: result.problem.message,
    reason: result.reason,
    ...(result.problem.couponCode === undefined ? {} : { code: result.problem.couponCode }),
  }
}

describe("what a coupon takes off", () => {
  it("reads a percent value as hundredths of a per cent", () => {
    // 1000 is ten per cent, not ten. Ten per cent of 1999 is 199.9.
    expect(amountOf(apply({ type: "percent", value: 1000 }))).toBe(200)
    expect(amountOf(apply({ type: "percent", value: 2500 }))).toBe(500)
    expect(amountOf(apply({ type: "percent", value: 1250 }))).toBe(250)
  })

  it("takes a fixed value as minor units", () => {
    expect(amountOf(apply({ type: "fixed", value: 500 }))).toBe(500)
  })

  it("rounds the fraction a percentage leaves, to a whole minor unit", () => {
    // 199.9 up, 99.95 up, 24.9875 down — nearest, halves away from zero.
    expect(amountOf(apply({ value: 1000 }))).toBe(200)
    expect(amountOf(apply({ value: 500 }))).toBe(100)
    expect(amountOf(apply({ value: 125 }))).toBe(25)
  })

  it("does not round to the currency's granularity, which is the total's rule", () => {
    // 1.995 dinar. Stripe settles BHD at two decimals, and it is the total
    // that has to be chargeable, not a component of it.
    expect(amountOf(apply({ value: 1000 }, linesOf({ p1: 19_950 }, "BHD")))).toBe(1995)
  })

  it("never takes off more than it applies to", () => {
    expect(amountOf(apply({ type: "fixed", value: 5000 }))).toBe(1999)
    expect(amountOf(apply({ type: "percent", value: 10_000 }))).toBe(1999)
  })

  it("comes off as a negative line, and is carried positive", () => {
    const result = apply({ type: "fixed", value: 500 })
    if (!result.ok) throw new Error("expected a discount")

    expect(result.discount.amount).toBe(500)
    expect(result.discount.line).toStrictEqual({
      nodeId: "",
      kind: "discount",
      label: "SAVE10",
      quantity: 1,
      unitAmount: -500,
      amount: -500,
    })
  })
})

describe("which products a coupon is for", () => {
  const CART = linesOf({ p1: 1000, p2: 2000, p3: 4000 })

  it("discounts the whole order when it names nothing", () => {
    expect(amountOf(apply({ value: 1000, appliesToNodeIds: [] }, CART))).toBe(700)
  })

  it("discounts only the products it names", () => {
    expect(amountOf(apply({ value: 1000, appliesToNodeIds: ["p1", "p2"] }, CART))).toBe(300)
  })

  it("ignores a product it names that is not in the cart", () => {
    expect(amountOf(apply({ value: 1000, appliesToNodeIds: ["p1", "ghost"] }, CART))).toBe(100)
  })

  it("refuses when nothing it names is in the cart", () => {
    expect(refusal(apply({ appliesToNodeIds: ["ghost"] }, CART))).toStrictEqual({
      message: "This code does not apply to anything in your order.",
      reason: "This code does not apply to anything in your order.",
      code: "SAVE10",
    })
  })

  it("refuses an empty cart, which applies to nothing by the same rule", () => {
    expect(refusal(apply({}, linesOf({}))).message).toBe(
      "This code does not apply to anything in your order.",
    )
  })
})

describe("when a coupon may be used", () => {
  it("refuses one the merchant switched off", () => {
    expect(refusal(apply({ active: false })).message).toBe("This code is no longer available.")
  })

  it("refuses one that has not started, and allows it on the minute it does", () => {
    expect(refusal(apply({ startsAt: new Date("2026-06-15T12:00:00.001Z") })).message).toBe(
      "This code is not available yet.",
    )
    expect(amountOf(apply({ startsAt: NOW }))).toBe(200)
  })

  it("refuses one that has ended, and allows it on the minute it does", () => {
    expect(refusal(apply({ endsAt: new Date("2026-06-15T11:59:59.999Z") })).message).toBe(
      "This code has expired.",
    )
    expect(amountOf(apply({ endsAt: NOW }))).toBe(200)
  })

  it("runs for ever when neither date is set", () => {
    expect(amountOf(apply({ startsAt: null, endsAt: null }))).toBe(200)
  })
})

describe("how many times a coupon may be used", () => {
  it("refuses one that has been fully redeemed", () => {
    expect(refusal(apply({ maxRedemptions: 5 }, linesOf(), 5)).message).toBe(
      "This code has been fully redeemed.",
    )
  })

  it("allows the last one", () => {
    expect(amountOf(apply({ maxRedemptions: 5 }, linesOf(), 4))).toBe(200)
  })

  it("is unlimited when the merchant set no limit", () => {
    expect(amountOf(apply({ maxRedemptions: null }, linesOf(), 9999))).toBe(200)
  })
})

describe("the money a coupon is in", () => {
  it("refuses a fixed coupon priced in another currency", () => {
    expect(refusal(apply({ type: "fixed", value: 500, currency: "USD" })).message).toBe(
      "This code cannot be used in this currency.",
    )
  })

  it("matches a currency whatever its case", () => {
    expect(amountOf(apply({ type: "fixed", value: 500, currency: "gbp" }))).toBe(500)
  })

  it("lets a coupon with no currency be used in any", () => {
    expect(amountOf(apply({ currency: null }, linesOf({ p1: 1999 }, "JPY")))).toBe(200)
  })
})

describe("how large an order has to be", () => {
  it("refuses one below the minimum", () => {
    expect(refusal(apply({ minimumAmount: 2000 })).message).toBe(
      "Your order is below the minimum for this code.",
    )
  })

  it("allows one exactly at it", () => {
    expect(amountOf(apply({ minimumAmount: 1999 }))).toBe(200)
  })

  it("measures the minimum against the whole order, not the discounted part", () => {
    const cart = linesOf({ p1: 1000, p2: 2000 })

    expect(amountOf(apply({ minimumAmount: 3000, appliesToNodeIds: ["p1"] }, cart))).toBe(100)
  })
})

describe("a coupon the merchant got wrong", () => {
  it.each([
    ["nothing", 0],
    ["a negative", -500],
    ["a fraction", 10.5],
  ])("tells the customer it is unavailable and the log that it is %s", (_label, value) => {
    const result = refusal(apply({ value }))

    expect(result.message).toBe("This code is no longer available.")
    expect(result.reason).toBe(`coupon SAVE10 has a value of ${String(value)}`)
  })

  it("refuses a percentage too small to be worth a minor unit", () => {
    // 0.01% of 100 is a hundredth of a penny.
    const result = refusal(apply({ value: 1 }, linesOf({ p1: 100 })))

    expect(result.message).toBe("This code does not apply to anything in your order.")
    expect(result.reason).toBe("coupon SAVE10 rounds to nothing against 100")
  })
})

describe("what a refusal carries", () => {
  it("names the code, so the component knows which field to mark", () => {
    const result = apply({ active: false, code: "BLACKFRIDAY" })

    expect(result.ok).toBe(false)
    expect(!result.ok && result.problem).toStrictEqual({
      code: "coupon-rejected",
      message: "This code is no longer available.",
      couponCode: "BLACKFRIDAY",
    })
  })
})
