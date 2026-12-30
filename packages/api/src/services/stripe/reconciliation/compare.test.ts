import { describe, expect, it } from "vitest"

import { compare } from "./compare"
import type { ListedCharge } from "../charges/list"

import type { ReconcilableOrder } from "@checkout-studio/database"

/**
 * What Stripe took against what we recorded.
 *
 * The four questions § Reconciliation asks, and the one it cannot: a
 * succeeded charge with no order of ours is either the case the architecture
 * exists to prevent or a payment the merchant took through their own
 * integration, and nothing in either listing tells them apart.
 */

const CHARGED = new Date("2026-06-15T11:30:00.000Z")

function charge(overrides: Partial<ListedCharge> = {}): ListedCharge {
  return {
    id: "ch_1",
    paymentIntentId: "pi_1",
    amount: 10_000,
    amountRefunded: 0,
    currency: "gbp",
    createdAt: CHARGED,
    ...overrides,
  }
}

function order(overrides: Partial<ReconcilableOrder> = {}): ReconcilableOrder {
  return {
    id: "ord_1",
    stripePaymentIntentId: "pi_1",
    currency: "GBP",
    total: 10_000,
    amountRefunded: 0,
    ...overrides,
  }
}

describe("a payment that reconciles", () => {
  it("finds nothing wrong with a charge and its order", () => {
    expect(compare([charge()], [order()])).toStrictEqual({
      discrepancies: [],
      unmatchedCharges: [],
    })
  })

  /*
   * Stripe writes currencies in lower case and a merchant sets them however
   * they like. One currency written two ways is not a divergence, and a
   * comparison that thought so would report every single payment.
   */
  it("reads GBP and gbp as the same currency", () => {
    expect(
      compare([charge({ currency: "GBP" })], [order({ currency: "gbp" })]).discrepancies,
    ).toStrictEqual([])
  })

  it("finds nothing wrong with a refund both sides agree on", () => {
    expect(
      compare([charge({ amountRefunded: 2_500 })], [order({ amountRefunded: 2_500 })])
        .discrepancies,
    ).toStrictEqual([])
  })

  it("finds nothing in two empty listings", () => {
    expect(compare([], [])).toStrictEqual({ discrepancies: [], unmatchedCharges: [] })
  })
})

describe("a charge with no order of ours", () => {
  it("names it rather than calling it an orphan", () => {
    const unmatched = charge({ id: "ch_unknown", paymentIntentId: "pi_unknown" })

    expect(compare([unmatched], [])).toStrictEqual({
      discrepancies: [],
      unmatchedCharges: [unmatched],
    })
  })

  it("names every one of them, in the order they were listed", () => {
    const first = charge({ id: "ch_a", paymentIntentId: "pi_a" })
    const second = charge({ id: "ch_b", paymentIntentId: "pi_b" })

    expect(compare([first, second], []).unmatchedCharges.map((found) => found.id)).toStrictEqual([
      "ch_a",
      "ch_b",
    ])
  })

  /*
   * A charge without an intent was taken some other way on an account the
   * merchant may use for anything. There is no order of ours to look for and
   * nothing to ask Stripe about, so it is not even a question.
   */
  it("says nothing at all about a charge with no payment intent", () => {
    expect(compare([charge({ paymentIntentId: null })], [])).toStrictEqual({
      discrepancies: [],
      unmatchedCharges: [],
    })
  })

  it("keeps a matched charge out of the unmatched ones", () => {
    expect(compare([charge()], [order()]).unmatchedCharges).toStrictEqual([])
  })
})

describe("an order with no charge behind it", () => {
  it("reports a phantom order", () => {
    expect(compare([], [order({ id: "ord_phantom" })]).discrepancies).toStrictEqual([
      {
        kind: "phantom_order",
        orderId: "ord_phantom",
        recordedAmount: 10_000,
        currency: "GBP",
      },
    ])
  })

  it("reports it with no charge id and no Stripe amount, because there are none", () => {
    const [found] = compare([], [order()]).discrepancies

    expect(found).not.toHaveProperty("stripeChargeId")
    expect(found).not.toHaveProperty("stripeAmount")
  })

  it("does not report an order a charge matched", () => {
    expect(compare([charge()], [order()]).discrepancies).toStrictEqual([])
  })

  it("reports only the orders nothing matched", () => {
    const listing = compare(
      [charge({ paymentIntentId: "pi_paid" })],
      [
        order({ id: "ord_paid", stripePaymentIntentId: "pi_paid" }),
        order({ id: "ord_phantom", stripePaymentIntentId: "pi_nothing" }),
      ],
    )

    expect(listing.discrepancies.map((found) => found.orderId)).toStrictEqual(["ord_phantom"])
  })

  /*
   * A charge the merchant took themselves cannot settle one of our orders, so
   * the order is still a phantom. Matching on anything looser than the intent
   * — an amount, a moment — would let an unrelated payment of theirs excuse an
   * order of ours that Stripe has no money behind.
   */
  it("is not excused by an unrelated charge for the same amount", () => {
    const listing = compare([charge({ paymentIntentId: "pi_theirs" })], [order()])

    expect(listing.discrepancies.map((found) => found.kind)).toStrictEqual(["phantom_order"])
    expect(listing.unmatchedCharges).toHaveLength(1)
  })
})

describe("totals that disagree", () => {
  it("reports what Stripe charged against what we recorded", () => {
    expect(compare([charge({ amount: 12_000 })], [order()]).discrepancies).toStrictEqual([
      {
        kind: "amount_mismatch",
        stripeChargeId: "ch_1",
        orderId: "ord_1",
        stripeAmount: 12_000,
        recordedAmount: 10_000,
        currency: "GBP",
      },
    ])
  })

  it("reports a charge for less than the order says too", () => {
    const [found] = compare([charge({ amount: 1 })], [order()]).discrepancies

    expect(found).toMatchObject({
      kind: "amount_mismatch",
      stripeAmount: 1,
      recordedAmount: 10_000,
    })
  })

  /*
   * Two amounts denominated differently are not equal because the numbers
   * are. `verifyPayment` refuses this before an order exists, so reaching it
   * means something is wrong that no amount comparison would catch.
   */
  it("reports a currency divergence even when the numbers match", () => {
    expect(
      compare([charge({ currency: "usd" })], [order({ currency: "GBP" })]).discrepancies,
    ).toStrictEqual([
      {
        kind: "amount_mismatch",
        stripeChargeId: "ch_1",
        orderId: "ord_1",
        stripeAmount: 10_000,
        recordedAmount: 10_000,
        currency: "GBP",
      },
    ])
  })

  it("does not also compare refunds across two currencies", () => {
    const listing = compare(
      [charge({ currency: "usd", amountRefunded: 5_000 })],
      [order({ currency: "GBP", amountRefunded: 0 })],
    )

    expect(listing.discrepancies.map((found) => found.kind)).toStrictEqual(["amount_mismatch"])
  })
})

describe("refunds the two sides disagree about", () => {
  it("reports a refund the order does not reflect", () => {
    expect(
      compare([charge({ amountRefunded: 4_000 })], [order({ amountRefunded: 0 })]).discrepancies,
    ).toStrictEqual([
      {
        kind: "refund_missing",
        stripeChargeId: "ch_1",
        orderId: "ord_1",
        stripeAmount: 4_000,
        recordedAmount: 0,
        currency: "GBP",
      },
    ])
  })

  it("reports a partial refund the order has only part of", () => {
    const [found] = compare(
      [charge({ amountRefunded: 4_000 })],
      [order({ amountRefunded: 1_000 })],
    ).discrepancies

    expect(found).toMatchObject({
      kind: "refund_missing",
      stripeAmount: 4_000,
      recordedAmount: 1_000,
    })
  })

  /*
   * The direction the spec's four kinds do not cover. Stripe's figure falls
   * when a refund fails or is reversed, and ours is set from whatever the
   * last delivery said, so the order can claim more went back than did.
   */
  it("reports a refund we hold and Stripe does not", () => {
    expect(
      compare([charge({ amountRefunded: 0 })], [order({ amountRefunded: 4_000 })]).discrepancies,
    ).toStrictEqual([
      {
        kind: "refund_overstated",
        stripeChargeId: "ch_1",
        orderId: "ord_1",
        stripeAmount: 0,
        recordedAmount: 4_000,
        currency: "GBP",
      },
    ])
  })

  it("reports the reversal of part of a refund", () => {
    const [found] = compare(
      [charge({ amountRefunded: 1_000 })],
      [order({ amountRefunded: 4_000 })],
    ).discrepancies

    expect(found).toMatchObject({ kind: "refund_overstated", stripeAmount: 1_000 })
  })

  /*
   * Two facts about one payment. A reader told only about the total would
   * correct it and believe the payment had reconciled.
   */
  it("reports a wrong total and a missing refund together", () => {
    const listing = compare(
      [charge({ amount: 12_000, amountRefunded: 4_000 })],
      [order({ total: 10_000, amountRefunded: 0 })],
    )

    expect(listing.discrepancies.map((found) => found.kind)).toStrictEqual([
      "amount_mismatch",
      "refund_missing",
    ])
  })
})

describe("a window with several of each", () => {
  it("reports the charges before the phantom orders, each in listing order", () => {
    const listing = compare(
      [
        charge({ id: "ch_mismatch", paymentIntentId: "pi_mismatch", amount: 999 }),
        charge({ id: "ch_refund", paymentIntentId: "pi_refund", amountRefunded: 500 }),
      ],
      [
        order({ id: "ord_mismatch", stripePaymentIntentId: "pi_mismatch" }),
        order({ id: "ord_refund", stripePaymentIntentId: "pi_refund" }),
        order({ id: "ord_phantom_a", stripePaymentIntentId: "pi_gone_a" }),
        order({ id: "ord_phantom_b", stripePaymentIntentId: "pi_gone_b" }),
      ],
    )

    expect(listing.discrepancies.map((found) => [found.kind, found.orderId])).toStrictEqual([
      ["amount_mismatch", "ord_mismatch"],
      ["refund_missing", "ord_refund"],
      ["phantom_order", "ord_phantom_a"],
      ["phantom_order", "ord_phantom_b"],
    ])
  })

  it("sorts each charge into exactly one outcome", () => {
    const listing = compare(
      [
        charge({ id: "ch_fine", paymentIntentId: "pi_fine" }),
        charge({ id: "ch_wrong", paymentIntentId: "pi_wrong", amount: 1 }),
        charge({ id: "ch_unknown", paymentIntentId: "pi_unknown" }),
        charge({ id: "ch_direct", paymentIntentId: null }),
      ],
      [
        order({ id: "ord_fine", stripePaymentIntentId: "pi_fine" }),
        order({ id: "ord_wrong", stripePaymentIntentId: "pi_wrong" }),
      ],
    )

    expect(listing.discrepancies.map((found) => found.kind)).toStrictEqual(["amount_mismatch"])
    expect(listing.unmatchedCharges.map((found) => found.id)).toStrictEqual(["ch_unknown"])
  })

  /*
   * Two succeeded charges for one intent would be a double charge, which no
   * Stripe account should produce. If one ever arrives it is compared twice
   * rather than quietly collapsed, because the figure that matters is how
   * much was taken and the second one was also taken.
   */
  it("compares a second charge for the same intent rather than dropping it", () => {
    const listing = compare(
      [charge({ id: "ch_first" }), charge({ id: "ch_second", amount: 12_000 })],
      [order()],
    )

    expect(listing.discrepancies.map((found) => [found.kind, found.stripeChargeId])).toStrictEqual([
      ["amount_mismatch", "ch_second"],
    ])
    expect(listing.unmatchedCharges).toStrictEqual([])
  })
})
