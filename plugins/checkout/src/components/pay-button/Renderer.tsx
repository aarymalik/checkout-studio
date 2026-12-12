"use client"

import type { ComponentRenderProps } from "@checkout-studio/plugin-sdk"
import type { ReactElement } from "react"

import { useCheckout } from "../../checkout/CheckoutProvider"

/**
 * Pay Button.
 *
 * ## It is not in the documented catalogue, and it has to exist
 *
 * component-library.md lists eleven checkout components and none of them
 * presses pay. The spec's answer to submitting is the core Button's
 * "Submits the form", which is the forms plugin's: it posts a form to our
 * own endpoint. A payment is not a form submission — it is Stripe's
 * confirmation against an intent the server creates mid-press — so a page
 * built only from the catalogue has a card field nobody can use.
 *
 * It belongs here rather than in core for the reason every other piece of
 * this does: a button that knows what a payment is is checkout business
 * logic, and core-content shipping one would put Stripe in the one plugin
 * every product uses.
 *
 * ## `type="button"`, deliberately
 *
 * The same rule the coupon keeps and for a sharper reason. A checkout page
 * usually has a form provider around it, and a submit button inside one
 * posts the form — so the default type would make pressing pay both take
 * the money and submit a half-filled address, in that order, with no way to
 * tell which happened.
 *
 * ## Disabled before the fields are ready, busy while paying
 *
 * Two different unpressable states and they are not the same mechanism.
 *
 * Before: genuinely `disabled`. There is nothing to pay with — Stripe.js is
 * still arriving, or the page cannot take money at all — and a real
 * disabled attribute is the only thing that stops a press from a keyboard.
 *
 * During: `aria-disabled` and `aria-busy`, like the coupon's. A `disabled`
 * attribute applied under somebody's finger moves focus to the body, and
 * doing that in the middle of a payment loses the place of the one person
 * who most needs to keep it.
 *
 * The label stays in the accessible name throughout, which
 * component-library.md asks for by name: a spinner that replaced the words
 * would leave a screen reader user with a button that had silently become
 * nameless halfway through a purchase.
 *
 * ## A second press is refused where it can be refused properly
 *
 * Not here. `aria-disabled` tells somebody the button is working, and the
 * provider is what actually declines a second attempt — with a ref, because
 * two presses in the same tick both read a `paying` that is still false. A
 * guard in this handler would read the same stale value and would be a
 * second, weaker copy of a rule that is already enforced.
 *
 * ## One live region, always mounted
 *
 * The coupon's rule. A region added at the moment it has something to say
 * is a region nothing was listening to, and what it has to say here is
 * whether somebody's card was taken.
 *
 * `incomplete` says nothing. Stripe's element has already drawn a message
 * under the field that is wrong, in the customer's language, and a second
 * sentence over here saying the same thing is noise — error-handling.md's
 * "form state preserved entirely" is about not disturbing somebody who has
 * one field left to fill in.
 */

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value : fallback
}

export function PayButtonRenderer({ className, props }: ComponentRenderProps): ReactElement {
  const checkout = useCheckout()

  const paying = checkout?.paying === true
  const ready = checkout?.canPay === true && checkout?.quote != null
  const outcome = checkout?.paymentOutcome ?? null

  const label = text(props["label"], "Pay now")

  /*
   * The decline's own words, which `declines.ts` chose for the code Stripe
   * sent, and a refusal's, which the server wrote about this basket. Both
   * say more than anything authorable in advance could.
   */
  const message =
    outcome === null
      ? ""
      : outcome.outcome === "failed"
        ? outcome.decline.message
        : outcome.outcome === "refused"
          ? outcome.problem.message
          : outcome.outcome === "paid"
            ? text(props["paidMessage"], "Thank you. Your payment is complete.")
            : outcome.outcome === "pending"
              ? text(
                  props["pendingMessage"],
                  "Your payment is being processed. We will email you when it completes.",
                )
              : ""

  const wrong = outcome?.outcome === "failed" || outcome?.outcome === "refused"

  return (
    <div className={className}>
      <button
        type="button"
        className={paying ? "ck-pay-waiting" : undefined}
        disabled={!ready && !paying}
        aria-disabled={paying ? true : undefined}
        aria-busy={paying ? true : undefined}
        onClick={() => {
          checkout?.pay()
        }}
      >
        {paying ? text(props["payingLabel"], "Taking payment…") : label}
      </button>

      <p role="status" aria-live="polite" className={wrong ? "ck-pay-failed" : "ck-pay-message"}>
        {message}
      </p>
    </div>
  )
}
