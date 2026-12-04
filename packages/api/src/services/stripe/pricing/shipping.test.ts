import type { ShippingSettings } from "@checkout-studio/schema"
import { describe, expect, it } from "vitest"

import { shippingFor } from "./shipping"

/**
 * What these protect is a charge for a choice nobody made.
 *
 * Delivery is the one part of a quote the customer picks from a list the
 * server wrote, so the cases below are mostly about the gap between what was
 * offered and what came back: nothing chosen, something chosen that is not on
 * offer, and the threshold that changes the price of everything on it.
 */

const STANDARD = { id: "standard", label: "Standard", amount: 399, description: "3–5 days" }
const EXPRESS = { id: "express", label: "Express", amount: 999 }

function settingsOf(overrides: Partial<ShippingSettings> = {}): ShippingSettings {
  return { methods: [STANDARD, EXPRESS], ...overrides }
}

describe("what is on offer", () => {
  it("offers every method the merchant configured, at its price", () => {
    const result = shippingFor(settingsOf(), undefined, 1000)

    expect(result?.methods).toStrictEqual([STANDARD, EXPRESS])
  })

  it("carries a method's description through, and leaves an absent one absent", () => {
    const result = shippingFor(settingsOf(), undefined, 1000)

    expect(result?.methods[0]?.description).toBe("3–5 days")
    expect(result?.methods[1]).not.toHaveProperty("description")
  })

  it("says there is no delivery at all when the page sells nothing physical", () => {
    expect(shippingFor(undefined, undefined, 1000)).toBeNull()
  })
})

describe("before the customer has picked", () => {
  it("charges nothing and ticks nothing", () => {
    const result = shippingFor(settingsOf(), undefined, 1000)

    expect(result?.amount).toBe(0)
    expect(result?.methodId).toBeUndefined()
  })

  it("does not quietly pick the cheapest to make the total look finished", () => {
    const result = shippingFor(settingsOf(), undefined, 1000)

    expect(result?.amount).not.toBe(STANDARD.amount)
  })
})

describe("once the customer has picked", () => {
  it("charges the method they chose", () => {
    expect(shippingFor(settingsOf(), "express", 1000)?.amount).toBe(999)
    expect(shippingFor(settingsOf(), "standard", 1000)?.amount).toBe(399)
  })

  it("ticks the method the quote was priced with", () => {
    expect(shippingFor(settingsOf(), "express", 1000)?.methodId).toBe("express")
  })

  it("ignores a method this page does not offer, rather than refusing the quote", () => {
    const result = shippingFor(settingsOf(), "teleport", 1000)

    expect(result?.methodId).toBeUndefined()
    expect(result?.amount).toBe(0)
    expect(result?.methods).toHaveLength(2)
  })
})

describe("the free-delivery threshold", () => {
  const FREE_OVER = settingsOf({ freeOver: 5000 })

  it("charges normally below it", () => {
    expect(shippingFor(FREE_OVER, "standard", 4999)?.amount).toBe(399)
  })

  it("is free exactly at it, because 'spend fifty pounds' includes fifty", () => {
    expect(shippingFor(FREE_OVER, "standard", 5000)?.amount).toBe(0)
  })

  it("is free above it", () => {
    expect(shippingFor(FREE_OVER, "standard", 9999)?.amount).toBe(0)
  })

  it("shows every method as free, which is what one threshold can say", () => {
    const result = shippingFor(FREE_OVER, "express", 5000)

    expect(result?.methods.map((method) => method.amount)).toStrictEqual([0, 0])
    expect(result?.amount).toBe(0)
  })

  it("keeps the method's own label rather than swapping in another", () => {
    const result = shippingFor(FREE_OVER, "express", 5000)

    expect(result?.methodId).toBe("express")
    expect(result?.methods[1]?.label).toBe("Express")
  })

  it("charges normally when the merchant set no threshold", () => {
    expect(shippingFor(settingsOf(), "standard", 1_000_000)?.amount).toBe(399)
  })

  it("measures against what is payable, so a coupon cannot buy free delivery", () => {
    // A £60 order with £20 off is a £40 order. The caller passes the
    // difference, and 4000 does not reach a 5000 threshold.
    expect(shippingFor(FREE_OVER, "standard", 4000)?.amount).toBe(399)
  })
})

describe("an amount that means a stage above went wrong", () => {
  it.each([
    ["a fraction", 19.99],
    ["a negative", -1],
    ["not a number", Number.NaN],
    ["an infinity", Number.POSITIVE_INFINITY],
  ])("throws rather than price delivery against %s", (_label, payable) => {
    expect(() => shippingFor(settingsOf(), "standard", payable)).toThrow(RangeError)
  })

  it("does not look at the amount when the page has no delivery", () => {
    expect(shippingFor(undefined, undefined, Number.NaN)).toBeNull()
  })
})
