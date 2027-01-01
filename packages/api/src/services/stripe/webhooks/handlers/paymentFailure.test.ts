import { describe, expect, it } from "vitest"

import { classifyFailure } from "./paymentFailure"

/**
 * Why a payment did not go through.
 *
 * The one distinction two alert rules depend on, pulling opposite ways: a card
 * the bank refused belongs in a P2 baseline, and a Stripe error pages on-call
 * at whatever hour it is. Both ways of being wrong are expensive — somebody
 * woken for a run of insufficient funds, or a real outage buried inside them.
 */

function failedWith(error: Record<string, unknown>): Record<string, unknown> {
  return { id: "evt_1", data: { object: { id: "pi_1", last_payment_error: error } } }
}

describe("a card the issuer refused", () => {
  it("is a decline, named by the code the issuer gave", () => {
    expect(
      classifyFailure(failedWith({ code: "card_declined", decline_code: "insufficient_funds" })),
    ).toStrictEqual({ code: "insufficient_funds", outcome: "declined" })
  })

  /*
   * `card_declined` is the same word for every refusal there is;
   * `insufficient_funds` is the one worth counting separately. Reporting the
   * broad code would collapse a baseline that exists to show a change in its
   * shape.
   */
  it("prefers the specific code to the general one", () => {
    const failure = classifyFailure(
      failedWith({ code: "card_declined", decline_code: "do_not_honor" }),
    )

    expect(failure.code).toBe("do_not_honor")
  })

  it("is a decline when Stripe sent only the general code", () => {
    expect(classifyFailure(failedWith({ code: "card_declined" }))).toStrictEqual({
      code: "card_declined",
      outcome: "declined",
    })
  })

  /*
   * A refusal Stripe elaborated with a reason this build has never heard of is
   * still a refusal. Classifying on the broad code is what keeps a decline
   * reason invented next year out of the P1 alert.
   */
  it("is a decline even when the specific reason is unrecognised", () => {
    expect(
      classifyFailure(failedWith({ code: "card_declined", decline_code: "invented_next_year" })),
    ).toStrictEqual({ code: "invented_next_year", outcome: "declined" })
  })

  /*
   * Stripe sends `decline_code` beside `card_declined`, so in practice both
   * arrive together. Classifying on whichever codes are present means a body
   * carrying only the specific one is still read correctly rather than falling
   * through to the P1 alert — the same defensiveness the rest of this reader
   * applies to bytes from another company's API.
   */
  it("is a decline when only the specific code arrived", () => {
    expect(classifyFailure(failedWith({ decline_code: "insufficient_funds" }))).toStrictEqual({
      code: "insufficient_funds",
      outcome: "declined",
    })
  })

  it("is a decline for every card problem in the shared mapping", () => {
    for (const code of ["insufficient_funds", "expired_card", "incorrect_cvc", "card_declined"]) {
      expect(classifyFailure(failedWith({ code })).outcome).toBe("declined")
    }
  })
})

describe("a payment that broke rather than being refused", () => {
  /*
   * In the shared decline mapping and deliberately not a decline: "Something
   * went wrong processing your card" is not a refusal, and filing it as one
   * would hide the failure the P1 rule exists to catch.
   */
  it("treats a processing error as an error", () => {
    expect(classifyFailure(failedWith({ code: "processing_error" }))).toStrictEqual({
      code: "processing_error",
      outcome: "errored",
    })
  })

  it("treats an API error as an error", () => {
    expect(
      classifyFailure(failedWith({ type: "api_error", code: "api_connection_error" })).outcome,
    ).toBe("errored")
  })

  it("treats a bad request as an error", () => {
    expect(
      classifyFailure(failedWith({ type: "invalid_request_error", code: "resource_missing" }))
        .outcome,
    ).toBe("errored")
  })
})

/**
 * A bank challenge the customer did not finish.
 *
 * Neither a refusal nor a fault. Counting it as an error would page on-call
 * for people who closed the tab on their bank's verification screen, which is
 * ordinary and common; counting it as a decline would put it in a baseline
 * where no issuer has refused anything.
 */
describe("a verification nobody completed", () => {
  it("is neither a decline nor an error", () => {
    expect(classifyFailure(failedWith({ code: "authentication_required" }))).toStrictEqual({
      code: "authentication_required",
      outcome: "unverified",
    })
  })

  it("stays unverified even when Stripe calls it a card error", () => {
    expect(
      classifyFailure(failedWith({ type: "card_error", code: "authentication_required" })).outcome,
    ).toBe("unverified")
  })
})

/**
 * A payload that says nothing usable.
 *
 * Errored, which is the conservative direction: a failure nobody can classify
 * is one somebody should look at, and the alternative — filing it as a decline
 * — is how a broken integration disappears into a baseline.
 */
describe("a failure Stripe did not describe", () => {
  it("is an unknown error when there is no error object at all", () => {
    expect(classifyFailure({ id: "evt_1", data: { object: { id: "pi_1" } } })).toStrictEqual({
      code: "unknown",
      outcome: "errored",
    })
  })

  it("is an unknown error when the error object names no code", () => {
    expect(classifyFailure(failedWith({ type: "card_error" }))).toStrictEqual({
      code: "unknown",
      outcome: "errored",
    })
  })

  it("is an unknown error when the code is an empty string", () => {
    expect(classifyFailure(failedWith({ code: "" })).code).toBe("unknown")
  })

  it("is an unknown error when the code is not a string", () => {
    expect(classifyFailure(failedWith({ code: 42 })).code).toBe("unknown")
  })

  it("does not throw on a body that is not an event", () => {
    for (const payload of [{}, { data: null }, { data: { object: null } }, { data: {} }]) {
      expect(classifyFailure(payload as Record<string, unknown>)).toStrictEqual({
        code: "unknown",
        outcome: "errored",
      })
    }
  })

  it("does not throw when the error is not an object", () => {
    expect(classifyFailure({ data: { object: { last_payment_error: "broken" } } }).outcome).toBe(
      "errored",
    )
  })
})
