import { describe, expect, it } from "vitest"

import { RATE_SCALE, shippingSettings, taxSettings } from "../src/document/schema"

/**
 * What a merchant configured, as the document carries it.
 *
 * These are the two settings the pricing engine reads that nobody can see on
 * the page: a shipping method's price and a tax rate are charged rather than
 * displayed, so a document that holds a wrong one is a shop that quietly
 * sells at the wrong figure. The cases below are mostly the shapes that
 * should not get in.
 */

const METHOD = { id: "standard", label: "Standard", amount: 399 }

describe("shipping", () => {
  it("accepts the methods a merchant offers", () => {
    const parsed = shippingSettings.parse({
      methods: [METHOD, { id: "express", label: "Express", amount: 999, description: "Tomorrow" }],
    })

    expect(parsed.methods).toHaveLength(2)
    expect(parsed.methods[1]?.description).toBe("Tomorrow")
  })

  it("allows a method that costs nothing", () => {
    expect(shippingSettings.parse({ methods: [{ ...METHOD, amount: 0 }] }).methods[0]?.amount).toBe(
      0,
    )
  })

  it("refuses an offer of no methods at all", () => {
    expect(shippingSettings.safeParse({ methods: [] }).success).toBe(false)
  })

  it("refuses two methods sharing an id, which a quote could not name apart", () => {
    const result = shippingSettings.safeParse({
      methods: [METHOD, { id: "standard", label: "Standard, again", amount: 599 }],
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe("Two shipping methods share an id")
  })

  it.each([
    ["a fraction", 3.99],
    ["a negative", -399],
    ["text", "399"],
  ])("refuses an amount that is %s", (_label, amount) => {
    expect(shippingSettings.safeParse({ methods: [{ ...METHOD, amount }] }).success).toBe(false)
  })

  it("refuses a method with no id or no label", () => {
    expect(shippingSettings.safeParse({ methods: [{ ...METHOD, id: "" }] }).success).toBe(false)
    expect(shippingSettings.safeParse({ methods: [{ ...METHOD, label: "" }] }).success).toBe(false)
  })

  it("refuses a field nobody declared, so a typo is not silently kept", () => {
    expect(shippingSettings.safeParse({ methods: [{ ...METHOD, ammount: 399 }] }).success).toBe(
      false,
    )
    expect(shippingSettings.safeParse({ methods: [METHOD], freeOvor: 5000 }).success).toBe(false)
  })

  it("takes a free-delivery threshold, and refuses one of nothing", () => {
    expect(shippingSettings.parse({ methods: [METHOD], freeOver: 5000 }).freeOver).toBe(5000)
    expect(shippingSettings.safeParse({ methods: [METHOD], freeOver: 0 }).success).toBe(false)
  })

  it("leaves the threshold out when the merchant set none", () => {
    expect(shippingSettings.parse({ methods: [METHOD] }).freeOver).toBeUndefined()
  })
})

describe("tax", () => {
  it("reads a rate as hundredths of a per cent", () => {
    // 2000 is twenty per cent, not twenty.
    expect(taxSettings.parse({ rate: 2000, inclusive: true }).rate).toBe(2000)
    expect(RATE_SCALE).toBe(10_000)
  })

  it("allows a rate of nothing and a rate of everything", () => {
    expect(taxSettings.parse({ rate: 0, inclusive: false }).rate).toBe(0)
    expect(taxSettings.parse({ rate: RATE_SCALE, inclusive: false }).rate).toBe(RATE_SCALE)
  })

  it("refuses a rate above a hundred per cent", () => {
    expect(taxSettings.safeParse({ rate: RATE_SCALE + 1, inclusive: false }).success).toBe(false)
  })

  it.each([
    ["a fraction", 20.5],
    ["a negative", -2000],
    ["text", "2000"],
  ])("refuses a rate that is %s", (_label, rate) => {
    expect(taxSettings.safeParse({ rate, inclusive: false }).success).toBe(false)
  })

  it("insists the merchant says whether prices already include it", () => {
    // Guessing costs every customer the rate, in one direction or the other.
    expect(taxSettings.safeParse({ rate: 2000 }).success).toBe(false)
  })

  it("refuses a field nobody declared", () => {
    expect(taxSettings.safeParse({ rate: 2000, inclusive: false, region: "GB" }).success).toBe(
      false,
    )
  })
})
