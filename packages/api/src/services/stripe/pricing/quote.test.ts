import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import type { CouponWithUse } from "@checkout-studio/database"
import type { Selections } from "@checkout-studio/types"
import { describe, expect, it } from "vitest"

import { QUOTE_LIFETIME_MS, buildQuote } from "./quote"
import type { QuoteInputs, QuoteOutcome } from "./quote"

/**
 * The five stages together.
 *
 * Each has its own exhaustive tests, so these are not about whether a
 * percentage is worked out correctly. They are about order: three stages read
 * what the ones before them produced, and run in the wrong sequence this
 * module does not fail, it charges a different number. So the cases that
 * matter are full carts whose totals can only come out right one way.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

function nodeOf(id: string, type: string, props: Node["props"]): Node {
  return {
    id,
    type,
    parentId: "root",
    children: [],
    props,
    styles: {},
    visibility: { hidden: false },
    animations: [],
    metadata: { locked: false },
  }
}

function schemaOf(
  nodes: readonly Node[],
  settings: CheckoutSchema["settings"] = {},
): CheckoutSchema {
  return {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: { currency: "GBP", ...settings },
    variables: {},
    root: "root",
    nodes: Object.fromEntries(
      [nodeOf("root", "core.section", {}), ...nodes].map((node) => [node.id, node]),
    ),
  }
}

const PRODUCT = nodeOf("p1", "checkout.product-card", { title: "A product", price: 10_000 })
const BUMP = nodeOf("b1", "checkout.order-bump", { title: "Gift wrap", price: 500 })

const DELIVERY = {
  methods: [
    { id: "standard", label: "Standard", amount: 399 },
    { id: "express", label: "Express", amount: 999 },
  ],
}

function couponOf(
  overrides: Partial<CouponWithUse["coupon"]> = {},
  redemptions = 0,
): CouponWithUse {
  return {
    redemptions,
    coupon: {
      id: "cpn_1",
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
    },
  }
}

function quote(overrides: Partial<QuoteInputs> = {}): QuoteOutcome {
  return buildQuote({
    schema: schemaOf([PRODUCT]),
    selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] },
    coupon: null,
    quoteId: "qt_1",
    now: NOW,
    ...overrides,
  })
}

function priced(outcome: QuoteOutcome) {
  if (!outcome.ok) throw new Error(`expected a quote, got: ${outcome.reason}`)
  return outcome.quote
}

function refusal(outcome: QuoteOutcome): { code: string; message: string; reason: string } {
  if (outcome.ok) throw new Error("expected a refusal")
  return { code: outcome.problem.code, message: outcome.problem.message, reason: outcome.reason }
}

describe("a quote with nothing but products", () => {
  it("prices the cart and leaves every other figure at nothing", () => {
    const result = priced(quote())

    expect(result.currency).toBe("GBP")
    expect(result.subtotal).toBe(10_000)
    expect(result.discount).toBe(0)
    expect(result.shipping).toBe(0)
    expect(result.tax).toBe(0)
    expect(result.total).toBe(10_000)
  })

  it("carries the id it was given and expires a quarter of an hour later", () => {
    const result = priced(quote({ quoteId: "qt_abc" }))

    expect(result.quoteId).toBe("qt_abc")
    expect(result.expiresAt).toBe(new Date(NOW.getTime() + QUOTE_LIFETIME_MS).toISOString())
    expect(QUOTE_LIFETIME_MS).toBe(900_000)
  })

  it("offers no delivery at all on a page that sells nothing physical", () => {
    const result = priced(quote())

    expect(result).not.toHaveProperty("shippingMethods")
    expect(result).not.toHaveProperty("shippingMethodId")
  })
})

describe("the order the stages run in", () => {
  const SCHEMA = schemaOf([PRODUCT, BUMP], {
    currency: "GBP",
    shipping: { ...DELIVERY, freeOver: 10_000 },
    tax: { rate: 2000, inclusive: false },
  })

  const CART: Selections = {
    items: [{ nodeId: "p1", quantity: 1 }],
    bumps: ["b1"],
    couponCode: "SAVE10",
    shippingMethodId: "standard",
  }

  it("discounts before measuring the delivery threshold", () => {
    /*
     * 10500 of goods, ten per cent off is 1050, leaving 9450 payable — which
     * does not reach the 10000 threshold, so delivery is still charged.
     * Measured before the discount it would have been free, and the customer
     * would have had the postage for typing a code.
     */
    const result = priced(quote({ schema: SCHEMA, selections: CART, coupon: couponOf() }))

    expect(result.subtotal).toBe(10_500)
    expect(result.discount).toBe(1050)
    expect(result.shipping).toBe(399)
  })

  it("frees the delivery once the discounted total does reach it", () => {
    const result = priced(
      quote({
        schema: SCHEMA,
        selections: { ...CART, items: [{ nodeId: "p1", quantity: 2 }] },
        coupon: couponOf(),
      }),
    )

    // 20500 of goods less 2050 is 18450, which clears 10000.
    expect(result.shipping).toBe(0)
  })

  it("taxes the discounted goods and the delivery together", () => {
    const result = priced(quote({ schema: SCHEMA, selections: CART, coupon: couponOf() }))

    // (10500 − 1050 + 399) × 20%
    expect(result.tax).toBe(1970)
  })

  it("adds up to a total that only this order produces", () => {
    const result = priced(quote({ schema: SCHEMA, selections: CART, coupon: couponOf() }))

    expect(result.total).toBe(10_500 - 1050 + 399 + 1970)
    expect(result.total).toBe(11_819)
  })
})

describe("what the quote says about delivery", () => {
  const SCHEMA = schemaOf([PRODUCT], { currency: "GBP", shipping: DELIVERY })

  it("offers the methods without ticking one before the customer picks", () => {
    const result = priced(quote({ schema: SCHEMA }))

    expect(result.shippingMethods?.map((method) => method.id)).toStrictEqual([
      "standard",
      "express",
    ])
    expect(result).not.toHaveProperty("shippingMethodId")
    expect(result.shipping).toBe(0)
  })

  it("ticks and charges the method that was chosen", () => {
    const result = priced(
      quote({
        schema: SCHEMA,
        selections: {
          items: [{ nodeId: "p1", quantity: 1 }],
          bumps: [],
          shippingMethodId: "express",
        },
      }),
    )

    expect(result.shippingMethodId).toBe("express")
    expect(result.shipping).toBe(999)
  })
})

describe("coupons", () => {
  it("records which coupon produced the discount, which the figure cannot", () => {
    const result = priced(
      quote({
        selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [], couponCode: "SAVE10" },
        coupon: couponOf(),
      }),
    )

    const line = result.lineItems.find((item) => item.kind === "discount")

    expect(line?.label).toBe("SAVE10")
    expect(line?.amount).toBe(-1000)
    expect(result.discount).toBe(1000)
  })

  it("refuses a code nothing was found for, and says so to the customer", () => {
    const result = refusal(
      quote({
        selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [], couponCode: "NOPE" },
        coupon: null,
      }),
    )

    expect(result).toStrictEqual({
      code: "coupon-rejected",
      message: "We do not recognise that code.",
      reason: "no coupon named NOPE",
    })
  })

  it("passes a refusal through as the discount stage wrote it", () => {
    const result = refusal(
      quote({
        selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [], couponCode: "SAVE10" },
        coupon: couponOf({ active: false }),
      }),
    )

    expect(result.code).toBe("coupon-rejected")
    expect(result.message).toBe("This code is no longer available.")
  })

  it("ignores a code that is only spaces, rather than refusing one", () => {
    const result = priced(
      quote({
        selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [], couponCode: "   " },
        coupon: null,
      }),
    )

    expect(result.discount).toBe(0)
    expect(result.lineItems.every((item) => item.kind !== "discount")).toBe(true)
  })
})

describe("a cart that cannot be priced", () => {
  it("passes the bland refusal through, with the reason for the log", () => {
    const result = refusal(
      quote({ selections: { items: [{ nodeId: "ghost", quantity: 1 }], bumps: [] } }),
    )

    expect(result.code).toBe("unavailable")
    expect(result.message).toBe(
      "This page cannot be priced right now. Please reload and try again.",
    )
    expect(result.reason).toBe("ghost is not in this revision")
  })

  it("does not look at a coupon for a cart it has already refused", () => {
    const result = refusal(
      quote({
        selections: { items: [{ nodeId: "ghost", quantity: 1 }], bumps: [], couponCode: "SAVE10" },
        coupon: couponOf({ active: false }),
      }),
    )

    expect(result.code).toBe("unavailable")
  })
})

describe("tax that is already in the price", () => {
  it("takes it out rather than adding it on", () => {
    const result = priced(
      quote({
        schema: schemaOf([PRODUCT], { currency: "GBP", tax: { rate: 2000, inclusive: true } }),
      }),
    )

    // 10000 inclusive of twenty per cent is 8333.33 and 1666.67 of tax; the
    // total is still the 10000 the customer was shown.
    expect(result.tax).toBe(1667)
    expect(result.total).toBe(10_000)
  })
})
