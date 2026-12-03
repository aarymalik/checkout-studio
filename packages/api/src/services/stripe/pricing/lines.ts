/**
 * What is in the cart, and what the merchant charges for it.
 *
 * docs/stripe-integration.md: "Prices come from the published revision, never
 * from the request. The client sends *which* product. The server looks up
 * *what it costs*." This is that lookup — the first stage of the quote, before
 * any coupon, shipping or tax has an opinion.
 *
 * ## It is given a revision, not a page id
 *
 * Pricing runs against the exact schema the renderer served, which is why this
 * takes one as an argument and reads nothing else. A node id the schema does
 * not hold is therefore not a stale page: the browser was served this
 * revision and is asking about something that is not in it. That is refused
 * rather than skipped, because a cart quietly missing a line is a cart whose
 * total means something other than what the customer is looking at.
 *
 * ## Nothing is rounded here
 *
 * Every amount is an integer times an integer, so nothing fractional can
 * arise yet — fractions arrive with percentage discounts and tax. The spec's
 * "rounding is applied once, at the end, per currency" means at the total, so
 * the subtotal leaves here exactly as it was summed and `roundToCharge` is the
 * last stage's to call, not this one's.
 *
 * What is checked is that each authored price *is* an integer. A merchant who
 * has somehow stored 19.99 has stored a price that cannot be charged, and the
 * place to notice is before the arithmetic rather than after it.
 *
 * ## Why the type names are written out
 *
 * `checkout.product-card` and `checkout.order-bump` are the checkout plugin's
 * registration names, and this cannot import them: plugins and this package
 * sit in the same layer. They are written here the way `plugins/core-embed`
 * writes `checkout.payment-element`, and a page priced by a server that does
 * not recognise its components would be priced at nothing, which is why the
 * unrecognised case is refused rather than ignored.
 */

import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import type { QuoteLineItem, QuoteProblem, Selections } from "@checkout-studio/types"

/** The checkout plugin's product. See above for why this is a literal. */
const PRODUCT_TYPE = "checkout.product-card"

/** The checkout plugin's order bump, which is always one of a thing. */
const BUMP_TYPE = "checkout.order-bump"

/**
 * The most of one product a cart may hold.
 *
 * This is a guard against arithmetic rather than a rule about shopping. A
 * quantity with no ceiling multiplies into an amount past the point where a
 * double counts in ones, and an amount that cannot be represented is an
 * amount that cannot be reconciled. Ten thousand of anything on a one-page
 * checkout is already past what the page is for, and Stripe's own limit on
 * the amount is enforced where the intent is created.
 */
const MAX_QUANTITY = 10_000

/** What the customer is told. The same words whatever went wrong, on purpose. */
const UNPRICEABLE: QuoteProblem = {
  code: "unavailable",
  message: "This page cannot be priced right now. Please reload and try again.",
}

export interface PricedLines {
  currency: string
  lineItems: readonly QuoteLineItem[]
  /** The sum of the lines, in minor units. Not yet rounded. */
  subtotal: number
}

/**
 * A refusal carries two messages, and only one of them leaves the server.
 *
 * `problem` is what the customer reads, and it says the same thing whichever
 * check failed: somebody probing a checkout should not be told whether a node
 * id exists, and somebody shopping is not helped by knowing. `reason` is for
 * the log, and names what actually happened.
 */
export type LinesResult =
  { ok: true; lines: PricedLines } | { ok: false; problem: QuoteProblem; reason: string }

function refuse(reason: string): LinesResult {
  return { ok: false, problem: UNPRICEABLE, reason }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

/**
 * A price a merchant authored, or null if there is nothing chargeable there.
 *
 * A product's sale price wins when it is set and above nothing, which is the
 * rule the Product Card already displays by; a card showing one price while
 * the bill said another would be the worst of both. Zero is a price — a bump
 * can be a free gift — but an absent one is not. The card falls back to zero
 * so that the editor canvas has something to draw, and this does not, because
 * the cost of being wrong here is giving the product away.
 */
function authoredPrice(props: Node["props"]): number | null {
  const list = props["price"]
  if (typeof list !== "number") return null

  const sale = props["salePrice"]
  const unit = typeof sale === "number" && sale > 0 ? sale : list

  return Number.isInteger(unit) && unit >= 0 ? unit : null
}

/**
 * One thing the browser asked to be priced.
 *
 * Products and bumps differ in three particulars and are checked identically
 * in every other, so they are flattened into one list and walked once rather
 * than looped over twice. The second loop was where the duplication would
 * have lived, and a check that exists twice is a check that gets fixed once.
 */
interface Requested {
  nodeId: string
  /** The node type this must be, and the words for when it is not. */
  type: string
  noun: string
  kind: "product" | "bump"
  quantity: number
}

function requestsIn(selections: Selections): readonly Requested[] {
  return [
    ...selections.items.map((item) => ({
      nodeId: item.nodeId,
      type: PRODUCT_TYPE,
      noun: "a product",
      kind: "product" as const,
      quantity: item.quantity,
    })),
    /*
     * A bump is one of a thing by definition — it is an offer somebody either
     * took or did not — so its quantity is not the browser's to send. It still
     * goes through the quantity check below, where one passes trivially,
     * rather than round it.
     */
    ...selections.bumps.map((nodeId) => ({
      nodeId,
      type: BUMP_TYPE,
      noun: "an order bump",
      kind: "bump" as const,
      quantity: 1,
    })),
  ]
}

/**
 * Prices the cart against the revision the customer was served.
 *
 * The currency is the page's and only the page's. Product and bump nodes each
 * carry a `currency` prop for the editor to draw with, and reading one here
 * would let a cart hold two currencies at once — so a page that has not set
 * one is refused, which is also what step 12's pre-publish validation exists
 * to stop happening.
 */
export function priceLines(schema: CheckoutSchema, selections: Selections): LinesResult {
  const currency = text(schema.settings.currency)
  if (currency === "") return refuse("the page has no currency set")

  const lineItems: QuoteLineItem[] = []
  const seen = new Set<string>()

  for (const request of requestsIn(selections)) {
    const { nodeId, quantity } = request

    if (seen.has(nodeId)) return refuse(`${nodeId} appears twice in the cart`)
    seen.add(nodeId)

    const node = schema.nodes[nodeId]
    if (node === undefined) return refuse(`${nodeId} is not in this revision`)
    if (node.type !== request.type) {
      return refuse(`${nodeId} is a ${node.type}, not ${request.noun}`)
    }

    if (!Number.isInteger(quantity) || quantity < 1) {
      return refuse(`${nodeId} was asked for ${String(quantity)} times`)
    }
    if (quantity > MAX_QUANTITY) {
      return refuse(`${nodeId} was asked for more than ${String(MAX_QUANTITY)} times`)
    }

    const unitAmount = authoredPrice(node.props)
    if (unitAmount === null) return refuse(`${nodeId} has no price that can be charged`)

    lineItems.push({
      nodeId,
      kind: request.kind,
      label: text(node.props["title"]),
      quantity,
      unitAmount,
      amount: unitAmount * quantity,
    })
  }

  return {
    ok: true,
    lines: {
      currency,
      lineItems,
      subtotal: lineItems.reduce((sum, line) => sum + line.amount, 0),
    },
  }
}
