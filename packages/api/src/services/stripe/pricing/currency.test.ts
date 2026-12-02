import { afterEach, describe, expect, it, vi } from "vitest"

import { chargeGranularity, roundToCharge } from "./currency"

/**
 * What these protect is the factor of a hundred.
 *
 * Every other bug in a pricing engine shows up as a total that looks wrong.
 * This one shows up as a total that looks right and is charged wrong, because
 * ¥1999 and £19.99 are the same integer and only the currency says which. So
 * the cases below are mostly a list of currencies, and the assertions are
 * exact numbers rather than shapes.
 *
 * The three-decimal and ISK rules are the ones a reader is most likely to
 * doubt, so each has a case naming the amount in words.
 */

afterEach(() => {
  vi.restoreAllMocks()
})

describe("chargeGranularity", () => {
  it("charges two-decimal currencies to the minor unit", () => {
    expect(chargeGranularity("USD")).toBe(1)
    expect(chargeGranularity("EUR")).toBe(1)
    expect(chargeGranularity("GBP")).toBe(1)
  })

  it("charges zero-decimal currencies to the minor unit, which is the major one", () => {
    expect(chargeGranularity("JPY")).toBe(1)
    expect(chargeGranularity("KRW")).toBe(1)
    expect(chargeGranularity("VND")).toBe(1)
    expect(chargeGranularity("XOF")).toBe(1)
  })

  it("charges three-decimal currencies in tens, because Stripe settles at two", () => {
    expect(chargeGranularity("BHD")).toBe(10)
    expect(chargeGranularity("KWD")).toBe(10)
    expect(chargeGranularity("JOD")).toBe(10)
    expect(chargeGranularity("OMR")).toBe(10)
    expect(chargeGranularity("TND")).toBe(10)
  })

  it("charges ISK and UGX in hundreds, because neither takes a fraction", () => {
    expect(chargeGranularity("ISK")).toBe(100)
    expect(chargeGranularity("UGX")).toBe(100)
  })

  it("treats HUF and TWD as ordinary, because their special case is payouts", () => {
    expect(chargeGranularity("HUF")).toBe(1)
    expect(chargeGranularity("TWD")).toBe(1)
  })

  it("accepts the lowercase codes Stripe's own API uses", () => {
    expect(chargeGranularity("usd")).toBe(1)
    expect(chargeGranularity("bhd")).toBe(10)
    expect(chargeGranularity("isk")).toBe(100)
    expect(chargeGranularity("Isk")).toBe(100)
  })

  it("gives an unknown but well-formed code ISO's own default", () => {
    expect(chargeGranularity("ZZZ")).toBe(1)
  })

  it("falls back to two decimals if a runtime ever resolves none", () => {
    /*
     * `maximumFractionDigits` is optional in the type and present in every
     * engine, so the fallback cannot be reached by passing a currency. It is
     * reached here to pin what it answers, because the wrong answer for a
     * two-decimal currency is a hundredfold overcharge.
     */
    vi.spyOn(Intl.NumberFormat.prototype, "resolvedOptions").mockReturnValue(
      {} as Intl.ResolvedNumberFormatOptions,
    )

    expect(chargeGranularity("USD")).toBe(1)
  })

  it("refuses a code it cannot read rather than assuming two decimals", () => {
    expect(() => chargeGranularity("US")).toThrow(RangeError)
    expect(() => chargeGranularity("DOLLAR")).toThrow(RangeError)
    expect(() => chargeGranularity("")).toThrow(RangeError)
  })
})

describe("roundToCharge", () => {
  it("leaves an amount that is already chargeable alone", () => {
    expect(roundToCharge(1999, "USD")).toBe(1999)
    expect(roundToCharge(1999, "JPY")).toBe(1999)
    expect(roundToCharge(0, "USD")).toBe(0)
  })

  it("rounds the fraction a percentage leaves behind", () => {
    expect(roundToCharge(199.9, "USD")).toBe(200)
    expect(roundToCharge(199.1, "USD")).toBe(199)
    expect(roundToCharge(199.9, "JPY")).toBe(200)
  })

  it("rounds a three-decimal amount to the nearest ten", () => {
    // 1.995 dinar, which Stripe cannot settle, becomes 2.000.
    expect(roundToCharge(1995, "BHD")).toBe(2000)
    expect(roundToCharge(1994, "BHD")).toBe(1990)
    expect(roundToCharge(1990, "BHD")).toBe(1990)
  })

  it("rounds an ISK amount to a whole króna", () => {
    // 12.5 krónur, which cannot be charged, becomes 13.
    expect(roundToCharge(1250, "ISK")).toBe(1300)
    expect(roundToCharge(1249, "ISK")).toBe(1200)
    expect(roundToCharge(49, "ISK")).toBe(0)
    expect(roundToCharge(50, "UGX")).toBe(100)
  })

  it("sends halves away from zero, so a discount matches the charge it cancels", () => {
    expect(roundToCharge(0.5, "USD")).toBe(1)
    expect(roundToCharge(-0.5, "USD")).toBe(-1)
    expect(roundToCharge(199.5, "USD")).toBe(200)
    expect(roundToCharge(-199.5, "USD")).toBe(-200)
  })

  it("rounds a negative amount, because a discount line is one", () => {
    expect(roundToCharge(-199.9, "USD")).toBe(-200)
    expect(roundToCharge(-1995, "BHD")).toBe(-2000)
  })

  it("rounds a vanishing negative to zero rather than minus zero", () => {
    // -0 survives arithmetic, JSON and a signature, and reads as a refund.
    expect(Object.is(roundToCharge(-0.2, "USD"), 0)).toBe(true)
    expect(Object.is(roundToCharge(-0, "USD"), 0)).toBe(true)
  })

  it("rounds once at the end, which is not the same as rounding each line", () => {
    const lines = [33.4, 33.3, 33.3]
    const total = lines.reduce((sum, line) => sum + line, 0)

    expect(roundToCharge(total, "USD")).toBe(100)
    expect(lines.map((line) => roundToCharge(line, "USD")).reduce((sum, n) => sum + n, 0)).toBe(99)
  })

  it("is not fooled by the fractions floating point leaves", () => {
    expect(roundToCharge(0.1 + 0.2, "USD")).toBe(0)
    expect(roundToCharge(1000.1 + 1000.2, "USD")).toBe(2000)
  })

  it("refuses to hand Stripe an amount the arithmetic above could not produce", () => {
    expect(() => roundToCharge(Number.NaN, "USD")).toThrow(RangeError)
    expect(() => roundToCharge(Number.POSITIVE_INFINITY, "USD")).toThrow(RangeError)
    expect(() => roundToCharge(Number.NEGATIVE_INFINITY, "USD")).toThrow(RangeError)
  })

  it("refuses a currency it cannot read, before rounding anything", () => {
    expect(() => roundToCharge(1999, "US")).toThrow(RangeError)
  })
})
