import type { PaymentDecline } from "@checkout-studio/plugin-checkout"
import type { StripeError } from "@stripe/stripe-js"

/**
 * What a customer is told when a payment fails, and what we log instead.
 *
 * ## Our words, never Stripe's
 *
 * error-handling.md fixes the copy for six codes and ends with the rule
 * that matters: "The raw decline code is logged. It is never shown."
 *
 * Stripe's own `message` is not shown either, which is the less obvious
 * half. Some of them are good and some name things a customer cannot act on
 * — a payment method type, an API field, an account in a state they have
 * never heard of — and which of the two arrives is Stripe's decision rather
 * than ours. One bland sentence we chose beats a good sentence most of the
 * time and a confusing one the rest.
 *
 * ## `decline_code` first, then `code`
 *
 * The table in the doc mixes the two, because the useful answer lives in
 * different places depending on the failure. An issuer declining for want
 * of funds arrives as `code: "card_declined"` with
 * `decline_code: "insufficient_funds"` — the code says a card was declined
 * and the decline code says the only part worth telling somebody. An
 * expired card arrives as `code: "expired_card"` with no decline code at
 * all.
 *
 * So the decline code is consulted first and the code second, and a decline
 * code we have no copy for falls through to the code's. That fallback is
 * what makes the generic card decline cover the long tail: `lost_card`,
 * `stolen_card`, `generic_decline` and the rest are all cards that were
 * declined, and "contact your bank or try another card" is the right thing
 * to say about every one of them.
 *
 * ## Nothing here decides whether to try again
 *
 * Every one of these is retryable by the customer and none is retryable by
 * us — the doc is explicit that there is no automatic retry, and a second
 * attempt on the same card is a button somebody presses. A `retryable` flag
 * would be true in every branch and read by nobody.
 */

/** The copy, verbatim from error-handling.md's table. */
const COPY: Readonly<Record<string, string>> = {
  insufficient_funds: "Your card doesn't have enough funds. Try another card.",
  expired_card: "That card has expired.",
  incorrect_cvc: "The security code is incorrect.",
  card_declined: "Your card was declined. Contact your bank or try another card.",
  processing_error: "Something went wrong processing your card. Try again.",
  authentication_required: "Your bank needs to verify this payment.",
}

/**
 * For a failure none of the codes describe, which includes every failure
 * that is ours rather than the card's. It says what happened, that money
 * did not move, and what to do.
 */
const UNKNOWN = "We could not take your payment. Nothing has been charged. Please try again."

/**
 * The plugin's type rather than one of ours.
 *
 * It is the shape a checkout shows, and there is no version of this that is
 * ours alone. The reason is Stripe's raw code where there was one, and its
 * error type otherwise — the only thing distinguishing an unreadable
 * failure from another.
 */
export type Decline = PaymentDecline

/** A code Stripe sent, as opposed to one it sent empty. */
function given(code: string | undefined): string | undefined {
  return code !== undefined && code !== "" ? code : undefined
}

/*
 * `hasOwn`, because the codes come from outside and a plain object inherits
 * `toString` and friends. A lookup by index signature would hand back a
 * function and the type checker would call it a string.
 */
function copyFor(code: string | undefined): string | undefined {
  const key = given(code)

  return key !== undefined && Object.hasOwn(COPY, key) ? COPY[key] : undefined
}

/**
 * For a failure that is not Stripe's to describe — a confirmation that came
 * back in a state nobody asked for, or with neither an intent nor an error
 * in it. The customer is told the same bland thing, and the reason names
 * what we actually saw so it can be found in the log.
 */
export function genericDecline(reason: string): Decline {
  return { message: UNKNOWN, reason }
}

export function declineFor(error: StripeError): Decline {
  return {
    message: copyFor(error.decline_code) ?? copyFor(error.code) ?? UNKNOWN,
    reason: given(error.decline_code) ?? given(error.code) ?? error.type,
  }
}
