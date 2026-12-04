/**
 * What delivery costs, and what the customer may choose between.
 *
 * This is the one stage that produces something to pick from rather than only
 * a figure. docs/stripe-integration.md: both the list and the tick are the
 * server's, because "a Shipping Selector has to show prices against the
 * options, and a component holding the prices would be a price the browser
 * could change". The Shipping Selector renders `quote.shippingMethods` and
 * ticks `quote.shippingMethodId`, and authors neither.
 *
 * ## Nothing chosen costs nothing
 *
 * A quote before the customer has picked a method carries the list, no tick
 * and no charge. The alternative — quietly selecting the cheapest so the
 * total looks complete — bills somebody for a choice they never made, and
 * the first they would know of it is the Order Summary disagreeing with the
 * radio buttons above it.
 *
 * ## An unknown method is ignored, where an unknown product is refused
 *
 * `lines.ts` refuses a cart naming a node this revision does not hold,
 * because that quote would be wrong about what is being bought. A method id
 * this page does not offer is a different thing: nothing is wrong with the
 * cart, and the only honest reading is that nothing has been chosen. So the
 * list comes back with no tick and the customer picks again.
 *
 * It cannot be used to pay less, which is what makes the forgiving answer the
 * safe one here: the price comes from the page's own list and a browser that
 * sends an unknown id gets charged nothing for delivery and shown no tick,
 * rather than getting a delivery it did not pay for.
 */

import type { ShippingMethod } from "@checkout-studio/types"
import type { ShippingSettings } from "@checkout-studio/schema"

export interface Shipping {
  /** What to offer, priced. Never empty: the schema requires a method. */
  methods: readonly ShippingMethod[]
  /** What this quote was priced with, absent until the customer picks. */
  methodId: string | undefined
  amount: number
}

/**
 * Prices delivery for a cart.
 *
 * `payable` is the subtotal less the discount — what the customer is actually
 * spending. A threshold measured before the discount would let a coupon buy
 * free delivery: a £60 order with £20 off is a £40 order, and a merchant who
 * offers both "20% off" and "free over £50" did not mean to give away the
 * postage on it.
 *
 * Meeting the threshold makes **every** method free rather than the cheapest
 * one. One threshold cannot say "free standard, express still £9.99" — that
 * wants a rule per method, which the settings do not have and which no page
 * has asked for yet. Named here so the next person reads a decision rather
 * than guessing at an oversight.
 *
 * Returns null when the page has no shipping at all, which is what a checkout
 * selling nothing physical looks like. The quote then carries no methods
 * rather than an empty list, because a page with nothing to choose should not
 * have to say so with an empty array.
 */
export function shippingFor(
  settings: ShippingSettings | undefined,
  chosenId: string | undefined,
  payable: number,
): Shipping | null {
  if (settings === undefined) return null

  if (!Number.isInteger(payable) || payable < 0) {
    throw new RangeError(`Cannot price delivery against ${String(payable)}`)
  }

  const free = settings.freeOver !== undefined && payable >= settings.freeOver

  /*
   * Rebuilt rather than spread. A spread keeps `description` as a key holding
   * undefined, and the contract's is optional in the strict sense — present
   * or absent, never present and empty — so the two do not meet.
   */
  const methods = settings.methods.map((method) => ({
    id: method.id,
    label: method.label,
    amount: free ? 0 : method.amount,
    ...(method.description === undefined ? {} : { description: method.description }),
  }))

  const chosen = chosenId === undefined ? undefined : methods.find((m) => m.id === chosenId)

  return {
    methods,
    methodId: chosen?.id,
    amount: chosen?.amount ?? 0,
  }
}
