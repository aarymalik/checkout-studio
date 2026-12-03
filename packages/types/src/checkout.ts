/**
 * What a browser and the pricing engine say to each other.
 *
 * ## Why these live here and not beside either side
 *
 * docs/stripe-integration.md: "every amount is computed on the server, from
 * the published schema, every time." That makes these shapes a wire contract,
 * and a wire contract written down twice is two contracts that agree until
 * somebody edits one. The checkout plugin renders them and
 * `packages/api/src/services/stripe/pricing` produces them, and neither may
 * import the other — they sit in the same layer. So they read one definition
 * from below, the same way `ApiResponse` already works.
 *
 * ## Inputs go up, amounts come down
 *
 * A request carries *selections* — which products, how many, which coupon code
 * somebody typed. It never carries an amount. A browser that could send a
 * total is a browser that can choose one.
 *
 * ## Every amount is an integer in minor units
 *
 * 1999, never 19.99. How many minor units make a major one is
 * `minorUnitsPerMajor` in `@checkout-studio/utils`, which both sides read, and
 * for three currencies it is not what ISO 4217 would tell you.
 */

export interface CartItem {
  /** The node that put this in the cart, which is how the server prices it. */
  nodeId: string
  quantity: number
}

export interface Selections {
  items: readonly CartItem[]
  /** The node ids of accepted order bumps. */
  bumps: readonly string[]
  couponCode?: string
  shippingMethodId?: string
}

export type QuoteLineKind = "product" | "bump" | "shipping" | "discount" | "tax"

export interface QuoteLineItem {
  nodeId: string
  kind: QuoteLineKind
  label: string
  quantity: number
  /** Minor units. */
  unitAmount: number
  amount: number
}

/**
 * A way of getting the order to somebody, and what it costs.
 *
 * ## Why this is on the quote and not in a merchant's props
 *
 * A Shipping Selector has to offer choices with prices against them, and a
 * price a component holds is a price the browser could change. What is
 * available depends on the cart and the address as well — a method that fits
 * one order does not fit the next — so it cannot be decided when the page is
 * built, only when the cart is priced.
 *
 * This extends the Quote in docs/stripe-integration.md, which describes the
 * shipping *total* but never what the customer chose it from. Recorded there.
 */
export interface ShippingMethod {
  id: string
  label: string
  /** Minor units. */
  amount: number
  /** "Arrives Tuesday", or whatever else is worth knowing. */
  description?: string
}

/** Something the customer should see, which does not stop them paying. */
export interface QuoteNotice {
  code: string
  message: string
}

export interface Quote {
  quoteId: string
  /** Signed by the server, so it cannot be altered between quote and payment. */
  signature: string
  expiresAt: string

  currency: string
  lineItems: readonly QuoteLineItem[]

  subtotal: number
  discount: number
  shipping: number
  tax: number
  total: number

  /**
   * What the customer may choose between, when the server offers a choice.
   *
   * Absent rather than empty when there is nothing to choose — a page with no
   * shipping at all should not have to carry an empty list to say so.
   */
  shippingMethods?: readonly ShippingMethod[]
  /**
   * Which method this quote was priced with.
   *
   * The server's answer rather than the browser's: a selector that marked a
   * method chosen because somebody clicked it would show a choice that the
   * total beside it had not been told about yet.
   */
  shippingMethodId?: string

  notices: readonly QuoteNotice[]
}

/** Why a quote could not be produced, in words a customer can read. */
export interface QuoteProblem {
  code: "unavailable" | "coupon-rejected" | "expired" | "unknown"
  message: string
  /** Which coupon was refused, when that is what happened. */
  couponCode?: string
}

export type QuoteResult = { ok: true; quote: Quote } | { ok: false; problem: QuoteProblem }
