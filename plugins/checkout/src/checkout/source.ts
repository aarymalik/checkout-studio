/**
 * Where a checkout gets its numbers.
 *
 * ## The seam, and why it is an interface rather than a function
 *
 * docs/stripe-integration.md: "every amount is computed on the server, from
 * the published schema, every time." Nothing in this plugin adds a price, and
 * nothing here knows how the server works out a total — it asks, and shows
 * what it is told.
 *
 * The provider depends on this type and never on an implementation. Phase 13
 * delivers the real one, which talks to the pricing engine; the tests here use
 * an in-memory one. That is not a convenience: it is what lets the components
 * be finished and checked before a single Stripe call exists, and it is why
 * this phase can be reviewed on its own.
 *
 * ## The shapes themselves are not ours
 *
 * They are the wire contract, and they live in `@checkout-studio/types` so
 * that the pricing engine producing them and the components rendering them
 * read one definition. They are re-exported here because this is where the
 * rest of the plugin already looks for them, and because what a component
 * needs to know is that its data comes from the seam.
 */

export type {
  CartItem,
  Quote,
  QuoteLineItem,
  QuoteLineKind,
  QuoteNotice,
  QuoteProblem,
  QuoteResult,
  Selections,
  ShippingMethod,
} from "@checkout-studio/types"

import type { QuoteResult, Selections } from "@checkout-studio/types"

export interface CheckoutDataSource {
  /**
   * Prices a set of selections.
   *
   * Called for every change that could move a number — a quantity, a bump, a
   * coupon, a shipping method — because the server is the only thing that
   * knows what any of them are worth. A component that adjusted a total itself
   * would be guessing, and the guess would be the number somebody pays.
   */
  quote(selections: Selections, signal?: AbortSignal): Promise<QuoteResult>
}
