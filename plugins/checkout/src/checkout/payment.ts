import type { ComponentType } from "react"
import type { Quote } from "@checkout-studio/types"

/**
 * Where a checkout's payment fields come from.
 *
 * The same shape of seam as `CheckoutDataSource`, and for the same reason.
 * Taking a card needs Stripe.js, a client secret from our own server and an
 * appearance built from the merchant's theme — all of which are properties
 * of the application doing the rendering. The plugin ships to anybody and
 * knows none of it.
 *
 * What the plugin owns is where the fields go on the page, what the
 * merchant can style, and what is shown when there are no fields to put
 * there — which is the part that matters most, because
 * docs/stripe-integration.md says this component "never degrades silently".
 */

export interface PaymentSurfaceProps {
  /**
   * The quote being paid.
   *
   * Passed rather than read from context so that a surface cannot be asked
   * to take a payment for a total nobody has: the component only renders
   * one once there is a quote, and this is how it says so.
   */
  quote: Quote
}

export type PaymentSurface = ComponentType<PaymentSurfaceProps>
