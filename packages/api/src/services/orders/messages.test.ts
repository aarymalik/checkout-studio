import { describe, expect, it } from "vitest"

import { disputeRaisedEmail } from "./messages"

/**
 * What a merchant is told when a customer's bank takes the money back.
 *
 * A chargeback is the one notification that is useless late, so most of
 * these are about the deadline being impossible to miss and the email
 * asking for the one action it cannot perform itself. The rest is the
 * merchant's own words going into HTML, which is the only untrusted thing
 * either of our emails has ever interpolated.
 */

const FACTS = {
  projectName: "Pottery Shop",
  pageTitle: "Winter Sale Checkout",
  orderId: "ord_1",
  currency: "GBP",
  total: 10_000,
  amountRefunded: 0,
  reason: "product_not_received",
  evidenceDueBy: new Date("2027-01-03T23:59:00.000Z"),
  fullName: "A Merchant",
}

describe("the subject line", () => {
  it("says what happened and by when", async () => {
    expect(disputeRaisedEmail(FACTS).subject).toBe(
      "A payment on Pottery Shop has been disputed — respond by 3 January 2027",
    )
  })

  it("promises no date when Stripe gave none", () => {
    // An inquiry sometimes has no deadline. Inventing one would be worse
    // than saying nothing about it.
    expect(disputeRaisedEmail({ ...FACTS, evidenceDueBy: null }).subject).toBe(
      "A payment on Pottery Shop has been disputed",
    )
  })

  it("names the project, so a merchant with several knows which", () => {
    expect(disputeRaisedEmail({ ...FACTS, projectName: "Second Shop" }).subject).toContain(
      "Second Shop",
    )
  })
})

describe("what the message says", () => {
  it("names the sale, the money and the bank's reason", () => {
    const { text } = disputeRaisedEmail(FACTS)

    expect(text).toContain("Order: ord_1")
    expect(text).toContain("Amount: £100.00")
    expect(text).toContain("Reason given: product not received")
  })

  it("names the checkout the payment came through", () => {
    expect(disputeRaisedEmail(FACTS).text).toContain("Winter Sale Checkout")
  })

  it("greets somebody who gave a name, and nobody who did not", () => {
    expect(disputeRaisedEmail(FACTS).text.startsWith("Hello A Merchant,")).toBe(true)
    expect(disputeRaisedEmail({ ...FACTS, fullName: null }).text.startsWith("Hello,")).toBe(true)
  })

  it("sends them to Stripe's dashboard, because that is where evidence is filed", () => {
    // § Disputes: the merchant submits it there. We are not the merchant of
    // record and cannot file on their behalf, so an action of ours would be
    // a step added to the most time-limited thing they ever do.
    const { text, html } = disputeRaisedEmail(FACTS)

    expect(text).toContain("Stripe dashboard")
    expect(html).toContain("Stripe dashboard")
    expect(html).not.toContain("<a ")
  })

  it("says a dispute nobody answers goes to the customer", () => {
    expect(disputeRaisedEmail(FACTS).text).toContain("decided for the customer")
  })

  it("tells them not to wait for another when there is no deadline", () => {
    expect(disputeRaisedEmail({ ...FACTS, evidenceDueBy: null }).text).toContain(
      "do not wait for us to send another",
    )
  })

  it("mentions what has already come back, when some has", () => {
    const { text, html } = disputeRaisedEmail({ ...FACTS, amountRefunded: 2_500 })

    expect(text).toContain("Already refunded: £25.00")
    expect(html).toContain("Already refunded: £25.00")
  })

  it("says nothing about refunds on an order that had none", () => {
    const { text, html } = disputeRaisedEmail(FACTS)

    expect(text).not.toContain("Already refunded")
    expect(html).not.toContain("Already refunded")
  })

  it("says we kept what the customer saw", () => {
    expect(disputeRaisedEmail(FACTS).text).toContain("exactly as it was published")
  })
})

describe("money a person can read", () => {
  it("reads a hundred-unit currency in major units", () => {
    expect(disputeRaisedEmail({ ...FACTS, currency: "USD", total: 2_599 }).text).toContain("$25.99")
  })

  it("reads a currency with no minor unit whole", () => {
    // 10,000 yen is ten thousand yen, not a hundred.
    expect(disputeRaisedEmail({ ...FACTS, currency: "JPY", total: 10_000 }).text).toContain(
      "¥10,000",
    )
  })

  it("shows the raw figure rather than failing on a code it cannot parse", () => {
    /*
     * The choice `minorUnitsPerMajor` documents for a formatter: an ugly
     * line in an email is survivable and failing to send a chargeback
     * notice is not.
     */
    const { text } = disputeRaisedEmail({ ...FACTS, currency: "XXXX", total: 10_000 })

    expect(text).toContain("10000 XXXX")
  })
})

describe("the merchant's own words in HTML", () => {
  it("escapes a project name that looks like markup", () => {
    const { html } = disputeRaisedEmail({
      ...FACTS,
      projectName: '<script>alert("x")</script>',
    })

    expect(html).not.toContain("<script>")
    expect(html).toContain("&lt;script&gt;")
  })

  it("escapes a page title that looks like markup", () => {
    const { html } = disputeRaisedEmail({ ...FACTS, pageTitle: "<img src=x onerror=y>" })

    expect(html).not.toContain("<img")
    expect(html).toContain("&lt;img")
  })

  it("escapes an ampersand rather than leaving a broken entity", () => {
    const { html } = disputeRaisedEmail({ ...FACTS, projectName: "Tea & Pottery" })

    expect(html).toContain("Tea &amp; Pottery")
  })

  it("leaves the text part as typed, because nothing renders it as markup", () => {
    const { text } = disputeRaisedEmail({ ...FACTS, projectName: "Tea & Pottery" })

    expect(text).toContain("Tea & Pottery")
  })
})
