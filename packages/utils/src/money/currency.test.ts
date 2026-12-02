import { afterEach, describe, expect, it, vi } from "vitest"

import { minorUnitsPerMajor } from "./currency"

/**
 * What these protect is the factor of a hundred.
 *
 * Every other bug about an amount shows as a figure that looks wrong. This one
 * shows as a figure that looks right, because 1999 is a plausible price in any
 * currency and only the divisor says whether it is ¥1999 or £19.99.
 */

afterEach(() => {
  vi.restoreAllMocks()
})

describe("minorUnitsPerMajor", () => {
  it("gives two-decimal currencies a hundred", () => {
    expect(minorUnitsPerMajor("USD")).toBe(100)
    expect(minorUnitsPerMajor("EUR")).toBe(100)
    expect(minorUnitsPerMajor("GBP")).toBe(100)
  })

  it("gives zero-decimal currencies one, because the minor unit is the major one", () => {
    expect(minorUnitsPerMajor("JPY")).toBe(1)
    expect(minorUnitsPerMajor("KRW")).toBe(1)
    expect(minorUnitsPerMajor("VND")).toBe(1)
    expect(minorUnitsPerMajor("XOF")).toBe(1)
  })

  it("gives three-decimal currencies a thousand", () => {
    expect(minorUnitsPerMajor("BHD")).toBe(1000)
    expect(minorUnitsPerMajor("KWD")).toBe(1000)
    expect(minorUnitsPerMajor("JOD")).toBe(1000)
    expect(minorUnitsPerMajor("OMR")).toBe(1000)
    expect(minorUnitsPerMajor("TND")).toBe(1000)
  })

  it("stores ISK, UGX and HUF times a hundred, whatever ISO says", () => {
    // ISO gives all three an exponent of nought. Stripe does not, and the
    // stored amount is the one Stripe is sent.
    expect(minorUnitsPerMajor("ISK")).toBe(100)
    expect(minorUnitsPerMajor("UGX")).toBe(100)
    expect(minorUnitsPerMajor("HUF")).toBe(100)
  })

  it("leaves TWD alone, because ISO already gives it two decimals", () => {
    expect(minorUnitsPerMajor("TWD")).toBe(100)
  })

  it("accepts the lowercase codes Stripe's own API uses", () => {
    expect(minorUnitsPerMajor("usd")).toBe(100)
    expect(minorUnitsPerMajor("jpy")).toBe(1)
    expect(minorUnitsPerMajor("isk")).toBe(100)
    expect(minorUnitsPerMajor("Huf")).toBe(100)
  })

  it("gives an unknown but well-formed code ISO's own default", () => {
    expect(minorUnitsPerMajor("ZZZ")).toBe(100)
  })

  it("falls back to two decimals if a runtime ever resolves none", () => {
    /*
     * `maximumFractionDigits` is optional in the type and present in every
     * engine, so the fallback cannot be reached by passing a currency. It is
     * reached here to pin what it answers.
     */
    vi.spyOn(Intl.NumberFormat.prototype, "resolvedOptions").mockReturnValue(
      {} as Intl.ResolvedNumberFormatOptions,
    )

    expect(minorUnitsPerMajor("USD")).toBe(100)
  })

  it("refuses a code it cannot read rather than assuming two decimals", () => {
    expect(() => minorUnitsPerMajor("US")).toThrow(RangeError)
    expect(() => minorUnitsPerMajor("DOLLAR")).toThrow(RangeError)
    expect(() => minorUnitsPerMajor("")).toThrow(RangeError)
  })

  it("reads an override before it reads Intl, so a bad code there still throws", () => {
    // The override map is consulted first; everything else must still parse.
    expect(() => minorUnitsPerMajor("ISKK")).toThrow(RangeError)
  })
})
