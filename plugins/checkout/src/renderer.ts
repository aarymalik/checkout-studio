import type { Plugin, PluginApi } from "@checkout-studio/plugin-sdk"

import { manifest } from "./manifest"
import { checkoutValidators } from "./validators"
import { orderSummary } from "./components/order-summary/definition"
import { trustBadges } from "./components/trust-badges/definition"
import { guaranteeBox } from "./components/guarantee-box/definition"
import { shippingSelector } from "./components/shipping-selector/definition"
import { taxSummary } from "./components/tax-summary/definition"
import { orderBump } from "./components/order-bump/definition"
import { paymentElement } from "./components/payment-element/definition"
import { payButton } from "./components/pay-button/definition"
import { coupon } from "./components/coupon/definition"
import { productCard } from "./components/product-card/definition"
import { productList } from "./components/product-list/definition"

/**
 * The renderer half.
 *
 * The provider is **not** registered here, and that is the one unusual thing
 * about this plugin. A checkout provider needs a data source, and a data
 * source is a property of the application doing the rendering rather than of
 * the plugin — the published app will supply the one that talks to the pricing
 * engine in Phase 13, and the tests supply one that answers from memory.
 *
 * `CheckoutProvider` is exported for whoever has one. Registering it through
 * `api.registerProvider` needs a source to hand it, and there is nothing
 * sensible to default to: a checkout with a made-up source would show made-up
 * prices.
 */
export const checkout: Plugin = {
  manifest,
  activate(api: PluginApi) {
    api.registerComponent(productCard)
    api.registerComponent(productList)
    api.registerComponent(orderSummary)
    api.registerComponent(coupon)
    api.registerComponent(orderBump)
    api.registerComponent(shippingSelector)
    api.registerComponent(paymentElement)
    api.registerComponent(payButton)
    api.registerComponent(taxSummary)
    api.registerComponent(trustBadges)
    api.registerComponent(guaranteeBox)

    for (const validator of checkoutValidators) api.registerDocumentValidator(validator)
  },
}

export {
  productCard,
  productList,
  orderSummary,
  coupon,
  orderBump,
  paymentElement,
  payButton,
  shippingSelector,
  taxSummary,
  trustBadges,
  guaranteeBox,
}
export { CheckoutProvider, useCheckout } from "./checkout/CheckoutProvider"
export type {
  Payer,
  PaymentDecline,
  PaymentOutcome,
  PaymentSurface,
  PaymentSurfaceProps,
} from "./checkout/payment"
export type { CheckoutProviderProps, CheckoutState } from "./checkout/CheckoutProvider"
export { formatMoney } from "./checkout/money"
