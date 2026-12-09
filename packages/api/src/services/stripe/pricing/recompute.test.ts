import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import type { CouponWithUse } from "@checkout-studio/database"
import type { Quote, Selections } from "@checkout-studio/types"
import { describe, expect, it } from "vitest"

import { buildQuote } from "./quote"
import { recomputeQuote } from "./recompute"
import { signQuote, type QuoteIdentity } from "./sign"

/**
 * The last check before somebody is charged.
 *
 * The cases that matter are the ones where the quote is perfectly valid and
 * the world has moved: a merchant edited a price, a coupon ran out, a page
 * was republished. A signature cannot see any of those, which is why the
 * cart is priced again rather than merely checked.
 */

const SECRET = "a-quote-signing-secret-of-32-chars-plus"
const IDENTITY: QuoteIdentity = { sessionId: "cs_1", revisionId: "rev_1" }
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

function schemaOf(price = 10_000, settings: CheckoutSchema["settings"] = {}): CheckoutSchema {
  return {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: { currency: "GBP", ...settings },
    variables: {},
    root: "root",
    nodes: {
      root: nodeOf("root", "core.section", {}),
      p1: nodeOf("p1", "checkout.product-card", { title: "A product", price }),
    },
  }
}

const CART: Selections = { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] }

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

/** A quote as the browser would have been given it. */
function issued(
  schema = schemaOf(),
  selections = CART,
  coupon: CouponWithUse | null = null,
): Quote {
  const built = buildQuote({ schema, selections, coupon, quoteId: "qt_1", now: NOW })

  if (!built.ok) throw new Error("the fixture does not price")

  return signQuote(built.quote, IDENTITY, SECRET)
}

function check(
  presented: Quote,
  overrides: Partial<Parameters<typeof recomputeQuote>[0]> = {},
): ReturnType<typeof recomputeQuote> {
  return recomputeQuote({
    presented,
    selections: CART,
    schema: schemaOf(),
    coupon: null,
    identity: IDENTITY,
    secret: SECRET,
    now: NOW,
    ...overrides,
  })
}

describe("a quote that is still true", () => {
  it("passes, and hands back the one that was presented", () => {
    const presented = issued()

    expect(check(presented)).toStrictEqual({ ok: true, quote: presented })
  })

  it("passes with a coupon that is still good", () => {
    const presented = issued(schemaOf(), { ...CART, couponCode: "SAVE10" }, couponOf())

    expect(
      check(presented, { selections: { ...CART, couponCode: "SAVE10" }, coupon: couponOf() }).ok,
    ).toBe(true)
  })

  it("passes a minute before it expires", () => {
    const presented = issued()

    expect(check(presented, { now: new Date(NOW.getTime() + 14 * 60_000) }).ok).toBe(true)
  })
})

describe("a quote that is not ours", () => {
  it("refuses one whose total was edited", () => {
    const presented = { ...issued(), total: 1 }

    expect(check(presented)).toStrictEqual({ ok: false, reason: "signature", detail: null })
  })

  it("refuses one presented for another session", () => {
    const presented = issued()

    expect(check(presented, { identity: { ...IDENTITY, sessionId: "cs_2" } })).toMatchObject({
      reason: "signature",
    })
  })

  it("refuses one priced against another revision", () => {
    const presented = issued()

    expect(check(presented, { identity: { ...IDENTITY, revisionId: "rev_2" } })).toMatchObject({
      reason: "signature",
    })
  })

  it("asks that first, so an altered quote is never called merely stale", () => {
    // Altered and old. The answer is that it was altered.
    const presented = { ...issued(), total: 1 }

    expect(check(presented, { now: new Date(NOW.getTime() + 60 * 60_000) })).toMatchObject({
      reason: "signature",
    })
  })
})

describe("a quote that has waited too long", () => {
  it("refuses one past its expiry", () => {
    const presented = issued()

    expect(check(presented, { now: new Date(NOW.getTime() + 15 * 60_000 + 1) })).toStrictEqual({
      ok: false,
      reason: "expired",
      detail: null,
    })
  })

  it("says expired rather than drifted when it is both", () => {
    /*
     * A basket left open while the merchant raised the price. The customer
     * is told their basket has been waiting, which is the thing they can
     * act on, rather than that the price moved.
     */
    const presented = issued()

    expect(
      check(presented, {
        schema: schemaOf(12_000),
        now: new Date(NOW.getTime() + 20 * 60_000),
      }),
    ).toMatchObject({ reason: "expired" })
  })
})

describe("a quote the world has moved under", () => {
  it("refuses one whose price the merchant raised", () => {
    const presented = issued()

    expect(check(presented, { schema: schemaOf(12_000) })).toStrictEqual({
      ok: false,
      reason: "drift",
      detail: null,
    })
  })

  it("refuses one whose price the merchant lowered", () => {
    // Cheaper is still a price nobody agreed to, and the customer should be
    // shown the new one rather than charged the old.
    const presented = issued()

    expect(check(presented, { schema: schemaOf(8_000) })).toMatchObject({ reason: "drift" })
  })

  it("refuses one whose coupon has since run out", () => {
    const withCoupon = { ...CART, couponCode: "SAVE10" }
    const presented = issued(schemaOf(), withCoupon, couponOf())

    expect(
      check(presented, {
        selections: withCoupon,
        coupon: couponOf({ maxRedemptions: 1 }, 1),
      }),
    ).toMatchObject({ reason: "drift" })
  })

  it("refuses one whose coupon has since expired", () => {
    const withCoupon = { ...CART, couponCode: "SAVE10" }
    const presented = issued(schemaOf(), withCoupon, couponOf())

    expect(
      check(presented, {
        selections: withCoupon,
        coupon: couponOf({ endsAt: new Date(NOW.getTime() - 1) }),
      }),
    ).toMatchObject({ reason: "drift" })
  })

  it("refuses a cart that no longer prices at all", () => {
    const presented = issued()

    expect(check(presented, { schema: schemaOf(10_000, { currency: undefined }) })).toMatchObject({
      reason: "unpriceable",
    })
  })

  it("keeps the reason for the log, which a customer is not shown", () => {
    const presented = issued()
    const result = check(presented, { selections: { items: [], bumps: [] } })

    expect(result).toMatchObject({ ok: false })
  })
})

describe("what counts as drift", () => {
  it("is not the total alone", () => {
    /*
     * Two of something at half the price is the same money and a different
     * order. A check that compared totals would let it through.
     */
    const presented = issued()

    expect(
      check(presented, {
        schema: schemaOf(5_000),
        selections: { items: [{ nodeId: "p1", quantity: 2 }], bumps: [] },
      }),
    ).toMatchObject({ reason: "drift" })
  })

  it("ignores the quote's own identity, which is not part of its price", () => {
    // A rebuild mints its own expiry; that is not the price changing.
    const presented = issued()

    expect(check(presented).ok).toBe(true)
  })
})
