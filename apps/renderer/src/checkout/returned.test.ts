import { describe, expect, it } from "vitest"

import { returnedSecret } from "./returned"

/**
 * A customer coming back from their bank.
 *
 * The test that matters most is the one about what is *not* read: the
 * status Stripe puts in the url is typed by whoever holds the browser, and
 * a checkout that believed it would hand a free order to anybody who can
 * edit an address bar.
 */

describe("a page that was returned to", () => {
  it("finds the secret Stripe sent it back with", () => {
    const search =
      "?payment_intent=pi_1&payment_intent_client_secret=pi_1_secret_abc&redirect_status=succeeded"

    expect(returnedSecret(search)).toBe("pi_1_secret_abc")
  })

  it("reads it without a leading question mark too", () => {
    expect(returnedSecret("payment_intent_client_secret=pi_1_secret_abc")).toBe("pi_1_secret_abc")
  })

  it("finds it wherever in the url it sits", () => {
    expect(returnedSecret("?a=1&payment_intent_client_secret=sec&z=2")).toBe("sec")
  })

  it("decodes what the url encoded", () => {
    expect(returnedSecret("?payment_intent_client_secret=pi%2F1%20secret")).toBe("pi/1 secret")
  })
})

describe("an ordinary visit", () => {
  it("is not a return", () => {
    // Nearly every visit. A checkout that asked Stripe about a payment on
    // every page load would be asking about a payment nobody has made.
    expect(returnedSecret("")).toBeUndefined()
  })

  it("is not a return because other parameters are on the url", () => {
    expect(returnedSecret("?utm_source=email&ref=newsletter")).toBeUndefined()
  })

  it("is not a return when the key carries no value", () => {
    /*
     * Stripe does not send the key without one, so a page carrying it is a
     * page somebody has been editing.
     */
    expect(returnedSecret("?payment_intent_client_secret=")).toBeUndefined()
  })
})

describe("what is deliberately not read", () => {
  it("ignores a status somebody typed", () => {
    /*
     * The whole point. `redirect_status=succeeded` with no secret beside it
     * is an address bar, not a payment, and this answers nothing — so
     * nothing downstream can call it paid.
     */
    expect(returnedSecret("?redirect_status=succeeded")).toBeUndefined()
  })

  it("ignores the intent id on its own", () => {
    // The id names a payment and proves nothing about it. Only the secret
    // lets us ask Stripe, and asking is what settles it.
    expect(returnedSecret("?payment_intent=pi_1&redirect_status=succeeded")).toBeUndefined()
  })
})
