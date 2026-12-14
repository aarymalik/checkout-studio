import type { ComponentType } from "react"
import type { Quote, QuoteProblem, Selections } from "@checkout-studio/types"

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
   * Offers the checkout a way to take the payment, and returns the undoing
   * of that.
   *
   * Called once the fields are ready to be paid from, and the returned
   * function called when they are not — fields still loading, or gone. A
   * checkout with nothing registered cannot be paid, which is what a Submit
   * Button reads to know whether to be pressable.
   */
  register: (payer: Payer) => () => void
  /**
   * Tells the checkout how a payment ended that it did not start.
   *
   * A redirect-based method takes the customer away to their bank and
   * brings them back to a page that has just loaded: nothing was pressed,
   * no payer ran, and the result is waiting in the url. The surface is the
   * half that can ask the processor what happened, so it is the half that
   * reports it.
   *
   * Separate from `register` because the two are opposite directions. One
   * offers the checkout a way to start something; this hands it the end of
   * something already over.
   */
  report: (outcome: PaymentOutcome) => void
  /**
   * The quote being paid.
   *
   * Passed rather than read from context so that a surface cannot be asked
   * to take a payment for a total nobody has: the component only renders
   * one once there is a quote, and this is how it says so.
   */
  quote: Quote
  /**
   * The basket that quote was priced for.
   *
   * A payment is not taken on a total alone. Whatever creates the charge
   * prices the cart again first, because a signed quote proves what we said
   * a basket cost and not that the basket is still the one in front of the
   * customer.
   */
  selections: Selections
}

/**
 * Why a payment did not happen, in words a customer reads.
 *
 * The application writes them. It is the half that talked to the payment
 * processor and the only half that knows a card from a bank transfer, so it
 * is the only half that can say anything more useful than "it did not work".
 * The plugin shows the sentence and logs the reason.
 */
export interface PaymentDecline {
  /** Shown to the customer. */
  message: string
  /** Logged, never rendered. */
  reason: string
}

/**
 * How an attempt to pay ended.
 *
 * Five answers rather than a success flag, because a checkout has five
 * different things to do with them.
 *
 * Paid and pending are both successes and not the same screen: one settled
 * while the customer waited, the other was accepted and is finished later
 * by whatever the application listens to. Telling the second customer their
 * payment went through would be a lie by a hair.
 *
 * Incomplete has no message. The fields themselves have already said which
 * part is missing, under the part that is missing, and a second sentence
 * elsewhere saying so is noise.
 *
 * Refused is the server declining to take this basket at all, in the same
 * shape a quote's refusal takes — so a component showing one does not need
 * a second vocabulary for it.
 */
export type PaymentOutcome =
  | { outcome: "paid"; intentId: string }
  | { outcome: "pending"; intentId: string }
  | { outcome: "incomplete"; reason: string }
  | { outcome: "refused"; problem: QuoteProblem }
  | { outcome: "failed"; decline: PaymentDecline }

/**
 * What the surface does when somebody presses pay.
 *
 * Registered rather than passed back, because the button is not inside the
 * fields. A Payment Element sits where the merchant put it and a Submit
 * Button sits where they put that, often in different containers, and
 * nothing in the schema makes one an ancestor of the other. The checkout
 * they are both inside is the only thing they share.
 */
export type Payer = () => Promise<PaymentOutcome>

export type PaymentSurface = ComponentType<PaymentSurfaceProps>
