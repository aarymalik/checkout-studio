import type { ComponentDefinition } from "@checkout-studio/plugin-sdk"

import { PaymentElementRenderer } from "./Renderer"
import { PAYMENT_STYLES } from "./styles"

/**
 * Payment Element's registration.
 *
 * `interactive: true`: it reads a quote that arrives after the page does,
 * and what it eventually draws is somebody typing a card number.
 *
 * `defaultProps` carries only words. There is nothing here a merchant can
 * configure about *how* a payment is taken — the methods on offer come from
 * their own Stripe dashboard and the look of the fields from their theme —
 * so what is left to author is what the page says around them, and what it
 * says when it cannot take money at all.
 */
export const paymentElement: ComponentDefinition = {
  type: "checkout.payment-element",
  name: "Payment Element",
  category: "Checkout",
  interactive: true,
  container: false,
  defaultProps: {
    label: "Payment",
    waitingMessage: "Payment options appear once your order has been priced.",
    unavailableMessage:
      "This checkout cannot take payments at the moment. Please contact the seller.",
  },
  defaultStyles: { display: "block", width: "100%" },
  descendantStyles: PAYMENT_STYLES,
  renderer: PaymentElementRenderer,
}
