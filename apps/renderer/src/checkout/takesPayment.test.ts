import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import { describe, expect, it } from "vitest"

import { takesPayment } from "./takesPayment"

/**
 * Whether a page has anywhere to take a payment.
 *
 * Asked so that the pages which are not checkouts — most of them — do not
 * spend a database query looking up a Stripe account they will never use.
 */

function nodeOf(id: string, type: string): Node {
  return {
    id,
    type,
    parentId: "root",
    children: [],
    props: {},
    styles: {},
    visibility: { hidden: false },
    animations: [],
    metadata: { locked: false },
  }
}

function pageOf(...types: string[]): CheckoutSchema {
  const nodes = types.map((type, index) => nodeOf(`n${String(index)}`, type))

  return {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: {},
    variables: {},
    root: "root",
    nodes: Object.fromEntries(
      [nodeOf("root", "core.page"), ...nodes].map((node) => [node.id, node]),
    ),
  }
}

describe("a page that takes payments", () => {
  it("is one with a Payment Element on it", () => {
    expect(takesPayment(pageOf("checkout.product-card", "checkout.payment-element"))).toBe(true)
  })

  it("is one wherever the element sits in the tree", () => {
    // A flat map, so nesting is not a thing this has to walk.
    expect(takesPayment(pageOf("checkout.payment-element"))).toBe(true)
  })
})

describe("a page that does not", () => {
  it("is a landing page", () => {
    expect(takesPayment(pageOf("core.section", "marketing.testimonial"))).toBe(false)
  })

  it("is a checkout with no payment element yet, which a half-built one is", () => {
    expect(takesPayment(pageOf("checkout.product-card", "checkout.order-summary"))).toBe(false)
  })

  it("is an empty page", () => {
    expect(takesPayment(pageOf())).toBe(false)
  })

  it("is not fooled by a type that merely starts the same way", () => {
    expect(takesPayment(pageOf("checkout.payment-element-wrapper"))).toBe(false)
  })
})
