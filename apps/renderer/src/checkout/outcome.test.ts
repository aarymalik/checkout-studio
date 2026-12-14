import { describe, expect, it } from "vitest"

import { outcomeFor } from "./outcome"

/**
 * What an intent's state means to a checkout.
 *
 * One definition read in two places — confirmation in the request, and a
 * customer coming back from their bank — so what is being checked is that
 * each state has exactly one meaning.
 */

describe("a payment that worked", () => {
  it("is paid when the money is taken", () => {
    expect(outcomeFor({ id: "pi_1", status: "succeeded" })).toEqual({
      outcome: "paid",
      intentId: "pi_1",
    })
  })

  it("is pending when it was only accepted", () => {
    /*
     * A bank debit is finished by a webhook minutes or days later. Telling
     * that customer their payment went through would be a lie by a hair.
     */
    expect(outcomeFor({ id: "pi_1", status: "processing" })).toEqual({
      outcome: "pending",
      intentId: "pi_1",
    })
  })
})

describe("a payment that did not", () => {
  const states = [
    "requires_payment_method",
    "requires_confirmation",
    "requires_action",
    "requires_capture",
    "canceled",
  ]

  it("is a failure in every other state", () => {
    for (const status of states) {
      expect(outcomeFor({ id: "pi_1", status }).outcome, status).toBe("failed")
    }
  })

  it("logs which state it was", () => {
    // The first thing anybody reading the log will want.
    for (const status of states) {
      const answer = outcomeFor({ id: "pi_1", status })

      expect(answer.outcome === "failed" ? answer.decline.reason : "", status).toBe(status)
    }
  })

  it("tells the customer nothing about it", () => {
    /*
     * None of those states is the customer's fault or their business, so
     * they get the bland sentence rather than an intent's vocabulary.
     */
    const answer = outcomeFor({ id: "pi_1", status: "requires_capture" })

    expect(answer.outcome === "failed" ? answer.decline.message : "").toBe(
      "We could not take your payment. Nothing has been charged. Please try again.",
    )
  })

  it("does not name the intent, because there is nothing to follow up", () => {
    const answer = outcomeFor({ id: "pi_1", status: "canceled" })

    expect(JSON.stringify(answer)).not.toContain("pi_1")
  })
})
