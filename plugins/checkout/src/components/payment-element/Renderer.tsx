"use client"

import type { ComponentRenderProps } from "@checkout-studio/plugin-sdk"
import type { ReactElement } from "react"

import { useCheckout } from "../../checkout/CheckoutProvider"

/**
 * Payment Element.
 *
 * ## It never degrades silently, and that is the whole design
 *
 * docs/stripe-integration.md: "Every other component may render a fallback.
 * This one shows an explicit unavailable state, because a checkout that
 * looks functional but cannot take money is worse than one that says so."
 *
 * Every other component in this plugin draws something plausible when it has
 * no data — a Product Card falls back to the merchant's authored price, an
 * Order Summary shows what it has. Doing that here would produce a page with
 * a total, a basket and an empty space where paying happens, which a
 * customer reads as a page still loading rather than as one that cannot take
 * their money.
 *
 * ## Three states, and the difference between two of them matters
 *
 * Unavailable: there is nowhere for payment fields to come from. The
 * merchant has not connected Stripe, or the application rendering this does
 * not do payments at all — the editor's canvas, a preview, a gallery.
 *
 * Waiting: there is somewhere, and no total yet. Ordinary, and a second
 * long.
 *
 * Ready: the surface is given the quote and draws the fields.
 *
 * A customer must be able to tell the first from the second at a glance,
 * which is why one is bordered and coloured and the other is not. "It will
 * be along in a moment" and "this shop cannot take your money" look alike
 * for exactly as long as nobody distinguishes them.
 *
 * ## Nothing here touches Stripe
 *
 * Loading Stripe.js, holding a client secret and building an appearance from
 * the theme are the application's, through `PaymentSurface`. The plugin
 * decides where the fields sit, what the merchant may style, and what is
 * shown when there are none.
 */

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value : fallback
}

export function PaymentElementRenderer({ className, props }: ComponentRenderProps): ReactElement {
  const checkout = useCheckout()
  const label = text(props["label"], "Payment")

  const Surface = checkout?.payment

  if (Surface === undefined) {
    return (
      <div className={className}>
        <p className="ck-payment-label">{label}</p>
        <p className="ck-payment-unavailable" role="status">
          {text(
            props["unavailableMessage"],
            "This checkout cannot take payments at the moment. Please contact the seller.",
          )}
        </p>
      </div>
    )
  }

  if (checkout?.quote == null) {
    return (
      <div className={className}>
        <p className="ck-payment-label">{label}</p>
        <p className="ck-payment-waiting" role="status">
          {text(props["waitingMessage"], "Payment options appear once your order has been priced.")}
        </p>
      </div>
    )
  }

  return (
    <div className={className}>
      <p className="ck-payment-label">{label}</p>
      <Surface
        quote={checkout.quote}
        selections={checkout.selections}
        register={checkout.registerPayer}
        report={checkout.reportPayment}
      />
    </div>
  )
}
