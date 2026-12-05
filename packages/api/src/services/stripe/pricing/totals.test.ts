import { describe, expect, it } from "vitest"

import { totalsFor } from "./totals"

/**
 * What these protect is the figure that reaches the bank.
 *
 * Everything above this module produces a component; this is the only place
 * that says what the customer pays. So the cases are the arithmetic, the
 * currencies where the arithmetic is not enough, and the inputs that mean one
 * of the stages above went wrong.
 */

describe("adding the components up", () => {
  it("totals a cart with nothing but products", () => {
    expect(totalsFor({ currency: "GBP", subtotal: 1999 })).toStrictEqual({
      subtotal: 1999,
      discount: 0,
      shipping: 0,
      tax: 0,
      total: 1999,
    })
  })

  it("subtracts the discount and adds the rest", () => {
    expect(
      totalsFor({
        currency: "GBP",
        subtotal: 5000,
        discount: 500,
        shipping: 399,
        tax: { amount: 920, included: false },
      }),
    ).toStrictEqual({
      subtotal: 5000,
      discount: 500,
      shipping: 399,
      tax: 920,
      total: 5819,
    })
  })

  it("treats every component as nothing until its stage exists", () => {
    expect(totalsFor({ currency: "GBP", subtotal: 1000, shipping: 250 }).total).toBe(1250)
    expect(
      totalsFor({ currency: "GBP", subtotal: 1000, tax: { amount: 200, included: false } }).total,
    ).toBe(1200)
    expect(totalsFor({ currency: "GBP", subtotal: 1000, discount: 250 }).total).toBe(750)
  })

  it("allows a discount that cancels the order exactly", () => {
    expect(totalsFor({ currency: "GBP", subtotal: 1999, discount: 1999 }).total).toBe(0)
  })

  it("allows an order of nothing", () => {
    expect(totalsFor({ currency: "GBP", subtotal: 0 }).total).toBe(0)
  })
})

describe("tax that is already in the price", () => {
  it("reports it without adding it, because the subtotal already holds it", () => {
    const amounts = totalsFor({
      currency: "GBP",
      subtotal: 10_000,
      tax: { amount: 1667, included: true },
    })

    expect(amounts.tax).toBe(1667)
    expect(amounts.total).toBe(10_000)
  })

  it("differs from the added sum by exactly the overcharge it prevents", () => {
    const inputs = { currency: "GBP", subtotal: 10_000 } as const

    const added = totalsFor({ ...inputs, tax: { amount: 1667, included: false } })
    const inside = totalsFor({ ...inputs, tax: { amount: 1667, included: true } })

    expect(added.total).toBe(11_667)
    expect(inside.total).toBe(10_000)
  })

  it("still subtracts the discount and adds the delivery around it", () => {
    const amounts = totalsFor({
      currency: "GBP",
      subtotal: 10_000,
      discount: 1000,
      shipping: 400,
      tax: { amount: 1567, included: true },
    })

    expect(amounts.total).toBe(9400)
    expect(amounts.tax).toBe(1567)
  })
})

describe("rounding, once, at the end", () => {
  it("changes nothing where every integer is chargeable", () => {
    expect(totalsFor({ currency: "USD", subtotal: 1999 }).total).toBe(1999)
    expect(totalsFor({ currency: "JPY", subtotal: 1999 }).total).toBe(1999)
  })

  it("rounds a three-decimal total to what Stripe settles", () => {
    // 1.995 dinar is not a figure Stripe will take; 2.000 is.
    expect(totalsFor({ currency: "BHD", subtotal: 1995 }).total).toBe(2000)
    expect(totalsFor({ currency: "KWD", subtotal: 1994 }).total).toBe(1990)
  })

  it("rounds an ISK total to a whole króna", () => {
    expect(totalsFor({ currency: "ISK", subtotal: 1250 }).total).toBe(1300)
    expect(totalsFor({ currency: "ISK", subtotal: 1249 }).total).toBe(1200)
  })

  it("rounds the total and not the components, which is what once means", () => {
    const amounts = totalsFor({ currency: "BHD", subtotal: 1995, shipping: 999 })

    // Each component is left as it arrived; only their sum is made chargeable.
    expect(amounts.subtotal).toBe(1995)
    expect(amounts.shipping).toBe(999)
    expect(amounts.total).toBe(2990)
  })

  it("leaves the lines and the total able to disagree, by less than one step", () => {
    const amounts = totalsFor({ currency: "BHD", subtotal: 1995 })
    const byHand = amounts.subtotal - amounts.discount + amounts.shipping + amounts.tax

    expect(amounts.total).not.toBe(byHand)
    expect(Math.abs(amounts.total - byHand)).toBeLessThan(10)
  })

  it("refuses a currency it cannot read, rather than totalling in a guess", () => {
    expect(() => totalsFor({ currency: "POUNDS", subtotal: 1999 })).toThrow(RangeError)
  })
})

describe("components that mean a stage above went wrong", () => {
  it.each([
    ["subtotal", { subtotal: 19.99 }],
    ["subtotal", { subtotal: -1 }],
    ["subtotal", { subtotal: Number.NaN }],
    ["discount", { subtotal: 1000, discount: 1.5 }],
    ["discount", { subtotal: 1000, discount: -1 }],
    ["shipping", { subtotal: 1000, shipping: 0.5 }],
    ["shipping", { subtotal: 1000, shipping: Number.POSITIVE_INFINITY }],
    ["tax", { subtotal: 1000, tax: { amount: -200, included: false } }],
  ])("throws rather than charge a %s that is not a whole minor unit", (name, input) => {
    expect(() => totalsFor({ currency: "GBP", ...input })).toThrow(
      new RegExp(`A quote's ${name} must be a whole number of minor units`),
    )
  })

  it("throws on a discount larger than the order, rather than owing money", () => {
    expect(() => totalsFor({ currency: "GBP", subtotal: 1999, discount: 2000 })).toThrow(
      "A discount of 2000 is more than a subtotal of 1999",
    )
  })
})
