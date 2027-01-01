import { describe, expect, it } from "vitest"

import { paymentIntentIn } from "./paymentIntentIn"

/**
 * The payment a delivery is about.
 *
 * What the reconciliation job reads to tell a lost payment from one whose
 * order is still on its way, so the two ways of being wrong are a null where
 * there should be an id — an orphan charge reported about a healthy payment —
 * and an id where there should be a null, which would excuse a real one.
 */

function body(object: Record<string, unknown>): Record<string, unknown> {
  return { id: "evt_1", data: { object } }
}

describe("a payment intent delivery", () => {
  it("is the object's own id", () => {
    expect(paymentIntentIn("payment_intent.succeeded", body({ id: "pi_1" }))).toBe("pi_1")
  })

  it("is read from every payment_intent type, not only the successful one", () => {
    for (const type of [
      "payment_intent.succeeded",
      "payment_intent.payment_failed",
      "payment_intent.requires_action",
      "payment_intent.canceled",
    ]) {
      expect(paymentIntentIn(type, body({ id: "pi_1" }))).toBe("pi_1")
    }
  })

  it("is null when the body carries no object id", () => {
    expect(paymentIntentIn("payment_intent.succeeded", { id: "evt_1" })).toBeNull()
  })

  it("is null when the id is empty", () => {
    expect(paymentIntentIn("payment_intent.succeeded", body({ id: "" }))).toBeNull()
  })
})

describe("any other delivery", () => {
  /*
   * A charge names its intent one level down, at data.object.payment_intent.
   * Reading data.object.id here would store a charge id in a column the
   * reconciliation job looks up payment intents in, which finds nothing — and
   * finding nothing reads as "no delivery in flight", which is an orphan
   * charge reported about a payment that was fine.
   */
  it("is null for a charge, whose object id is the charge", () => {
    expect(
      paymentIntentIn("charge.refunded", body({ id: "ch_1", payment_intent: "pi_1" })),
    ).toBeNull()
  })

  it("is null for a dispute", () => {
    expect(
      paymentIntentIn("charge.dispute.created", body({ id: "dp_1", payment_intent: "pi_1" })),
    ).toBeNull()
  })

  it("is null for an account event", () => {
    expect(paymentIntentIn("account.updated", body({ id: "acct_1" }))).toBeNull()
  })

  /*
   * A prefix match, not a substring one. Stripe has no such type today, and a
   * type that merely contains the words is not one of ours to read.
   */
  it("is null for a type that only mentions a payment intent", () => {
    expect(paymentIntentIn("invoice.payment_intent.created", body({ id: "pi_1" }))).toBeNull()
  })

  /*
   * The prefix carries its dot, so the match is on the event family and not on
   * a name that merely begins with the same letters. Stripe has no such type,
   * which is the point: this holds if one is ever added.
   */
  it("is null for a type beginning with the family's name but not the family", () => {
    expect(paymentIntentIn("payment_intents.created", body({ id: "pi_1" }))).toBeNull()
  })
})
