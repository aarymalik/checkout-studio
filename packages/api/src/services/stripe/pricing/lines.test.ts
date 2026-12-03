import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import type { Selections } from "@checkout-studio/types"
import { describe, expect, it } from "vitest"

import { priceLines } from "./lines"

/**
 * What these protect is that the server prices the page rather than the
 * request.
 *
 * Every refusal below is a cart the browser could have sent and the page does
 * not support, and in each case the test checks two separate things: that it
 * was refused, and that the customer was told the same bland sentence as
 * every other refusal. The second matters as much as the first — a message
 * that named the node that was missing would answer questions for somebody
 * taking the checkout apart.
 */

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

/** `null` for a page that never set one; `undefined` would take the default. */
function schemaOf(nodes: readonly Node[], currency: string | null = "GBP"): CheckoutSchema {
  const root = nodeOf("root", "core.section", {})

  return {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: currency === null ? {} : { currency },
    variables: {},
    root: "root",
    nodes: Object.fromEntries([root, ...nodes].map((node) => [node.id, node])),
  }
}

const PRODUCT = "checkout.product-card"
const BUMP = "checkout.order-bump"

function product(id: string, props: Node["props"] = {}): Node {
  return nodeOf(id, PRODUCT, { title: "A product", price: 1999, ...props })
}

function bump(id: string, props: Node["props"] = {}): Node {
  return nodeOf(id, BUMP, { title: "Gift wrapping", price: 499, ...props })
}

function cart(overrides: Partial<Selections> = {}): Selections {
  return { items: [], bumps: [], ...overrides }
}

/** Every refusal says this and nothing more. */
const BLAND = "This page cannot be priced right now. Please reload and try again."

function refusal(result: ReturnType<typeof priceLines>): { reason: string; message: string } {
  if (result.ok) throw new Error("expected a refusal")
  return { reason: result.reason, message: result.problem.message }
}

describe("pricing what is in the cart", () => {
  it("prices a single product from the revision, not the request", () => {
    const result = priceLines(
      schemaOf([product("p1")]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )

    expect(result).toStrictEqual({
      ok: true,
      lines: {
        currency: "GBP",
        subtotal: 1999,
        lineItems: [
          {
            nodeId: "p1",
            kind: "product",
            label: "A product",
            quantity: 1,
            unitAmount: 1999,
            amount: 1999,
          },
        ],
      },
    })
  })

  it("multiplies by the quantity the browser asked for", () => {
    const result = priceLines(
      schemaOf([product("p1")]),
      cart({ items: [{ nodeId: "p1", quantity: 3 }] }),
    )

    expect(result.ok && result.lines.lineItems[0]?.amount).toBe(5997)
    expect(result.ok && result.lines.subtotal).toBe(5997)
  })

  it("adds up several products", () => {
    const result = priceLines(
      schemaOf([product("p1"), product("p2", { price: 500 })]),
      cart({
        items: [
          { nodeId: "p1", quantity: 2 },
          { nodeId: "p2", quantity: 1 },
        ],
      }),
    )

    expect(result.ok && result.lines.subtotal).toBe(4498)
  })

  it("adds an accepted bump, and leaves out one nobody accepted", () => {
    const schema = schemaOf([product("p1"), bump("b1"), bump("b2")])

    const accepted = priceLines(
      schema,
      cart({ items: [{ nodeId: "p1", quantity: 1 }], bumps: ["b1"] }),
    )
    expect(accepted.ok && accepted.lines.subtotal).toBe(2498)
    expect(accepted.ok && accepted.lines.lineItems.map((line) => line.kind)).toStrictEqual([
      "product",
      "bump",
    ])

    const declined = priceLines(schema, cart({ items: [{ nodeId: "p1", quantity: 1 }] }))
    expect(declined.ok && declined.lines.subtotal).toBe(1999)
  })

  it("charges a bump once, whatever else is in the cart", () => {
    const result = priceLines(
      schemaOf([product("p1"), bump("b1")]),
      cart({ items: [{ nodeId: "p1", quantity: 9 }], bumps: ["b1"] }),
    )

    const line = result.ok ? result.lines.lineItems.find((item) => item.kind === "bump") : undefined
    expect(line?.quantity).toBe(1)
    expect(line?.amount).toBe(499)
  })

  it("prices an empty cart at nothing rather than refusing", () => {
    const result = priceLines(schemaOf([product("p1")]), cart())

    expect(result).toStrictEqual({
      ok: true,
      lines: { currency: "GBP", lineItems: [], subtotal: 0 },
    })
  })

  it("ignores a price the browser tried to send", () => {
    const tampered = {
      items: [{ nodeId: "p1", quantity: 1, unitAmount: 1, price: 1, amount: 1 }],
      bumps: [],
    } as unknown as Selections

    const result = priceLines(schemaOf([product("p1")]), tampered)

    expect(result.ok && result.lines.subtotal).toBe(1999)
  })
})

describe("the price the merchant authored", () => {
  it("prefers a sale price over the list price", () => {
    const result = priceLines(
      schemaOf([product("p1", { price: 1999, salePrice: 1499 })]),
      cart({ items: [{ nodeId: "p1", quantity: 2 }] }),
    )

    expect(result.ok && result.lines.lineItems[0]?.unitAmount).toBe(1499)
    expect(result.ok && result.lines.subtotal).toBe(2998)
  })

  it("ignores a sale price of nothing, which is how one is cleared", () => {
    const zero = priceLines(
      schemaOf([product("p1", { price: 1999, salePrice: 0 })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )
    expect(zero.ok && zero.lines.subtotal).toBe(1999)

    const negative = priceLines(
      schemaOf([product("p1", { price: 1999, salePrice: -500 })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )
    expect(negative.ok && negative.lines.subtotal).toBe(1999)
  })

  it("allows a price of nothing, because a bump can be a free gift", () => {
    const result = priceLines(
      schemaOf([product("p1"), bump("b1", { price: 0 })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }], bumps: ["b1"] }),
    )

    expect(result.ok && result.lines.subtotal).toBe(1999)
    expect(result.ok && result.lines.lineItems[1]?.amount).toBe(0)
  })

  it("refuses a price that is not there, rather than giving the product away", () => {
    const result = priceLines(
      schemaOf([nodeOf("p1", PRODUCT, { title: "A product" })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )

    expect(refusal(result)).toStrictEqual({
      reason: "p1 has no price that can be charged",
      message: BLAND,
    })
  })

  it.each([
    ["a fraction", 19.99],
    ["a negative", -1999],
    ["something that is not a number", "1999"],
    ["an infinity", Number.POSITIVE_INFINITY],
    ["a nothing at all", Number.NaN],
  ])("refuses a price that is %s", (_label, price) => {
    const result = priceLines(
      schemaOf([product("p1", { price })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )

    expect(refusal(result).message).toBe(BLAND)
  })

  it("takes the label from the title, trimmed, and tolerates none", () => {
    const result = priceLines(
      schemaOf([product("p1", { title: "  Spaced  " }), bump("b1", { title: 7 })]),
      cart({ items: [{ nodeId: "p1", quantity: 1 }], bumps: ["b1"] }),
    )

    expect(result.ok && result.lines.lineItems.map((line) => line.label)).toStrictEqual([
      "Spaced",
      "",
    ])
  })
})

describe("carts this page cannot support", () => {
  it("refuses a page with no currency, rather than guessing one", () => {
    const result = priceLines(
      schemaOf([product("p1")], null),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )

    expect(refusal(result)).toStrictEqual({
      reason: "the page has no currency set",
      message: BLAND,
    })
  })

  it("takes the currency from the page, never from a node", () => {
    const result = priceLines(
      schemaOf([product("p1", { currency: "USD" })], "JPY"),
      cart({ items: [{ nodeId: "p1", quantity: 1 }] }),
    )

    expect(result.ok && result.lines.currency).toBe("JPY")
  })

  it("refuses a node this revision does not hold", () => {
    const result = priceLines(
      schemaOf([product("p1")]),
      cart({ items: [{ nodeId: "ghost", quantity: 1 }] }),
    )

    expect(refusal(result)).toStrictEqual({
      reason: "ghost is not in this revision",
      message: BLAND,
    })
  })

  it("refuses a node that is on the page but is not a product", () => {
    const result = priceLines(
      schemaOf([nodeOf("t1", "core.text", { text: "hello" })]),
      cart({ items: [{ nodeId: "t1", quantity: 1 }] }),
    )

    expect(refusal(result).reason).toBe("t1 is a core.text, not a product")
  })

  it("refuses a bump that is a product, and a product that is a bump", () => {
    const schema = schemaOf([product("p1"), bump("b1")])

    expect(refusal(priceLines(schema, cart({ bumps: ["p1"] }))).reason).toBe(
      "p1 is a checkout.product-card, not an order bump",
    )
    expect(
      refusal(priceLines(schema, cart({ items: [{ nodeId: "b1", quantity: 1 }] }))).reason,
    ).toBe("b1 is a checkout.order-bump, not a product")
  })

  it("refuses the same node twice, whether as two items or an item and a bump", () => {
    const schema = schemaOf([product("p1"), bump("b1")])

    expect(
      refusal(
        priceLines(
          schema,
          cart({
            items: [
              { nodeId: "p1", quantity: 1 },
              { nodeId: "p1", quantity: 1 },
            ],
          }),
        ),
      ).reason,
    ).toBe("p1 appears twice in the cart")

    expect(refusal(priceLines(schema, cart({ bumps: ["b1", "b1"] }))).reason).toBe(
      "b1 appears twice in the cart",
    )
  })

  it.each([
    ["none", 0],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["not a number at all", Number.NaN],
  ])("refuses a quantity of %s", (_label, quantity) => {
    const result = priceLines(
      schemaOf([product("p1")]),
      cart({ items: [{ nodeId: "p1", quantity }] }),
    )

    expect(refusal(result).message).toBe(BLAND)
  })

  it("allows ten thousand of something and refuses ten thousand and one", () => {
    const schema = schemaOf([product("p1", { price: 1 })])

    const allowed = priceLines(schema, cart({ items: [{ nodeId: "p1", quantity: 10_000 }] }))
    expect(allowed.ok && allowed.lines.subtotal).toBe(10_000)

    const refused = priceLines(schema, cart({ items: [{ nodeId: "p1", quantity: 10_001 }] }))
    expect(refusal(refused).reason).toBe("p1 was asked for more than 10000 times")
  })
})
