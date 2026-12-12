import type { ComponentDefinition } from "@checkout-studio/plugin-sdk"

import { PayButtonRenderer } from "./Renderer"
import { PAY_BUTTON_STYLES } from "./styles"

/**
 * Pay Button's registration.
 *
 * `interactive: true`: pressing it takes money.
 *
 * `defaultProps` carries only words, and only the two that cannot be read
 * from what happened. A decline says what the card said and a refusal says
 * what the server said — both more useful than anything authorable in
 * advance — so what is left to write is the label, what it says while it is
 * working, and what the page says once the money is taken.
 */
export const payButton: ComponentDefinition = {
  type: "checkout.pay-button",
  name: "Pay Button",
  category: "Checkout",
  interactive: true,
  container: false,
  defaultProps: {
    label: "Pay now",
    payingLabel: "Taking payment…",
    paidMessage: "Thank you. Your payment is complete.",
    pendingMessage: "Your payment is being processed. We will email you when it completes.",
  },
  defaultStyles: { display: "block", width: "100%" },
  descendantStyles: PAY_BUTTON_STYLES,
  renderer: PayButtonRenderer,
}
