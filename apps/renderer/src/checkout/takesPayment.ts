import type { CheckoutSchema } from "@checkout-studio/schema"

/**
 * Whether this page has anywhere to take a payment.
 *
 * Asked before the connection is looked up, so that a page selling nothing
 * does not spend a database query on a Stripe account it will never use.
 * Most published pages are not checkouts — a landing page, a thank-you page
 * — and every one of them would otherwise pay for the one that is.
 *
 * The scan itself is free by comparison. The nodes are a flat map already in
 * memory, parsed a moment ago to render the page.
 *
 * The type is written out for the reason `pricing/lines.ts` writes it out:
 * it is the checkout plugin's registration name, and this cannot import the
 * plugin's definitions without pulling a component tree into a module that
 * only wants a string.
 */

const PAYMENT_ELEMENT = "checkout.payment-element"

export function takesPayment(document: CheckoutSchema): boolean {
  return Object.values(document.nodes).some((node) => node.type === PAYMENT_ELEMENT)
}
