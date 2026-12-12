import type { StripeError } from "@stripe/stripe-js"
import { describe, expect, it } from "vitest"

import { declineFor } from "./declines"

/**
 * What a customer is told when a payment fails.
 *
 * Two rules are being held to throughout: the copy is the one
 * error-handling.md fixes, and the raw code is logged and never shown.
 */

function errorOf(fields: Partial<StripeError>): StripeError {
  return { type: "card_error", ...fields } as StripeError
}

describe("the copy a customer is shown", () => {
  it("names the funds when the issuer declined for want of them", () => {
    const decline = declineFor(
      errorOf({ code: "card_declined", decline_code: "insufficient_funds" }),
    )

    expect(decline.message).toBe("Your card doesn't have enough funds. Try another card.")
  })

  it("is read from the code where there is no decline code", () => {
    expect(declineFor(errorOf({ code: "expired_card" })).message).toBe("That card has expired.")
  })

  it("covers the long tail of declines through the code", () => {
    /*
     * `lost_card`, `stolen_card`, `generic_decline` and the rest have no
     * copy of their own and must not fall to the generic failure: they are
     * cards that were declined, and the customer should be told so.
     */
    const decline = declineFor(errorOf({ code: "card_declined", decline_code: "stolen_card" }))

    expect(decline.message).toBe("Your card was declined. Contact your bank or try another card.")
  })

  it("says nothing was charged when it cannot say what went wrong", () => {
    const decline = declineFor(errorOf({ type: "api_error" }))

    expect(decline.message).toBe(
      "We could not take your payment. Nothing has been charged. Please try again.",
    )
  })

  it("is never Stripe's own words", () => {
    /*
     * Some of Stripe's messages name a payment method type, an API field or
     * an account state, and which arrives is their decision rather than
     * ours.
     */
    const decline = declineFor(
      errorOf({ type: "invalid_request_error", message: "No such payment_method: pm_123" }),
    )

    expect(decline.message).not.toContain("pm_123")
  })

  it("answers for every code the documented table names", () => {
    const table: ReadonlyArray<[string, string]> = [
      ["insufficient_funds", "Your card doesn't have enough funds. Try another card."],
      ["expired_card", "That card has expired."],
      ["incorrect_cvc", "The security code is incorrect."],
      ["card_declined", "Your card was declined. Contact your bank or try another card."],
      ["processing_error", "Something went wrong processing your card. Try again."],
      ["authentication_required", "Your bank needs to verify this payment."],
    ]

    for (const [code, message] of table) {
      expect(declineFor(errorOf({ code })).message).toBe(message)
    }
  })
})

describe("what is logged instead", () => {
  it("is the decline code, which is the part worth ranking", () => {
    const decline = declineFor(
      errorOf({ code: "card_declined", decline_code: "insufficient_funds" }),
    )

    expect(decline.reason).toBe("insufficient_funds")
  })

  it("is the code where there is no decline code", () => {
    expect(declineFor(errorOf({ code: "incorrect_cvc" })).reason).toBe("incorrect_cvc")
  })

  it("is the error's type where there is neither", () => {
    // Without it an unreadable failure would be indistinguishable from
    // any other, and these are the ones worth paging somebody about.
    expect(declineFor(errorOf({ type: "api_error" })).reason).toBe("api_error")
  })

  it("does not fall back to an empty code Stripe sent", () => {
    expect(declineFor(errorOf({ type: "api_connection_error", code: "" })).reason).toBe(
      "api_connection_error",
    )
  })
})

describe("a code from outside", () => {
  it("cannot reach what every object inherits", () => {
    /*
     * A plain object has a `toString`, and a lookup by index signature
     * would hand it back while the type checker called it a string.
     */
    const decline = declineFor(errorOf({ type: "api_error", code: "toString" }))

    expect(decline.message).toBe(
      "We could not take your payment. Nothing has been charged. Please try again.",
    )
  })

  it("logs that code anyway, since it is what Stripe said", () => {
    expect(declineFor(errorOf({ type: "api_error", code: "constructor" })).reason).toBe(
      "constructor",
    )
  })
})
