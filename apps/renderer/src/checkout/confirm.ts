import type { QuoteProblem } from "@checkout-studio/types"
import type { Stripe, StripeElements } from "@stripe/stripe-js"

import { declineFor, genericDecline } from "./declines"
import type { Decline } from "./declines"
import type { PaymentStart } from "./start"

/**
 * Taking the payment.
 *
 * Three steps in an order that is not negotiable, which is the reason they
 * live together in one function rather than in whichever component has the
 * button.
 *
 * ## Why `elements.submit()` comes before the intent exists
 *
 * Stripe's deferred flow validates and collects on the client first, then
 * creates the intent, then confirms. Submitting afterwards would be the
 * natural reading of the words and the wrong way round: the intent is
 * created for one amount with one idempotency key, so an intent minted
 * before we know the customer has even filled the form in leaves a stale
 * one behind every time somebody presses pay with an empty card field.
 *
 * Doing it first also means the commonest failure — a half-filled form —
 * costs no server call at all.
 *
 * ## Five answers, because the caller has five different things to do
 *
 * Paid and pending are both successes and not the same screen. A card
 * settles in the request; a bank debit comes back `processing` and is
 * confirmed by a webhook minutes or days later, and telling that customer
 * their payment went through would be a lie by a hair. The order is written
 * by the webhook in both cases.
 *
 * Incomplete carries no message. Stripe's element has already drawn its own
 * under the field that is wrong, in the customer's language, and a second
 * sentence saying the same thing somewhere else is noise. The code is
 * returned to be logged, not shown.
 *
 * Refused is the server declining to start a payment, in the same shape a
 * quote's refusal takes — almost always a basket that needs pricing again.
 * The component showing it does not need a second vocabulary for it.
 *
 * Failed is the card: declined, expired, wrong security code. `declines.ts`
 * decides what that says.
 *
 * ## Confirmed without leaving the page where it can be
 *
 * `redirect: "if_required"` keeps a card payment in the request and lets a
 * redirect-based method navigate away to the return url. The alternative
 * redirects everybody, which would mean a full page load between pressing
 * pay and being told it worked, on the method most people use.
 *
 * ## It does not retry
 *
 * Same rule as `start.ts`, and now for a second reason: `elements.submit()`
 * must not be called twice for one confirmation. Whether to try again is
 * the customer's, through the button.
 */

export type Confirmation =
  /** Settled. The money is taken. */
  | { outcome: "paid"; intentId: string }
  /** Accepted and not settled. A webhook finishes it. */
  | { outcome: "pending"; intentId: string }
  /** The form is not filled in. Stripe's element says which part. */
  | { outcome: "incomplete"; reason: string }
  /** The server would not start a payment for this basket. */
  | { outcome: "refused"; problem: QuoteProblem }
  /** The payment was attempted and did not work. */
  | { outcome: "failed"; decline: Decline }

export interface ConfirmInput {
  stripe: Stripe
  elements: StripeElements
  /**
   * Asks the server for a client secret. A function rather than the secret
   * itself, because the secret must not exist yet when this is called.
   */
  start: () => Promise<PaymentStart>
  /** Where a redirect-based method comes back to. */
  returnUrl: string
}

export async function confirmPayment(input: ConfirmInput): Promise<Confirmation> {
  const submitted = await input.elements.submit()

  if (submitted.error !== undefined) {
    return {
      outcome: "incomplete",
      reason: submitted.error.code ?? submitted.error.type,
    }
  }

  const started = await input.start()

  if (!started.ok) return { outcome: "refused", problem: started.problem }

  const result = await input.stripe.confirmPayment({
    elements: input.elements,
    clientSecret: started.clientSecret,
    confirmParams: { return_url: input.returnUrl },
    redirect: "if_required",
  })

  if (result.error !== undefined) return { outcome: "failed", decline: declineFor(result.error) }

  const intent = result.paymentIntent

  if (intent.status === "succeeded") return { outcome: "paid", intentId: intent.id }
  if (intent.status === "processing") return { outcome: "pending", intentId: intent.id }

  /*
   * Everything else is a payment that did not happen: a method that needs
   * an action Stripe could not take, or an intent back where it started.
   * The status is the reason, because which one it was is the first thing
   * anybody reading the log will want.
   */
  return { outcome: "failed", decline: genericDecline(intent.status) }
}
