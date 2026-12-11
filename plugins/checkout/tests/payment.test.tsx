import { render, screen, waitFor } from "@testing-library/react"
import type { ReactElement, ReactNode } from "react"
import { describe, expect, it } from "vitest"

import { CheckoutProvider } from "../src/checkout/CheckoutProvider"
import type { PaymentSurface } from "../src/checkout/payment"
import type { CheckoutDataSource, Quote, Selections } from "../src/checkout/source"
import { paymentElement } from "../src/components/payment-element/definition"
import { productCard } from "../src/components/product-card/definition"
import { expectNoViolations } from "./axe"
import { nodeOf } from "./support"

/**
 * Payment Element.
 *
 * docs/stripe-integration.md: "Every other component may render a fallback.
 * This one shows an explicit unavailable state, because a checkout that
 * looks functional but cannot take money is worse than one that says so."
 *
 * So the tests that matter are the two that look alike and are not: a
 * checkout waiting for a total, and a checkout that will never have
 * anywhere to pay.
 */

function quoteOf(): Quote {
  return {
    quoteId: "qt_1",
    signature: "sig",
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    currency: "GBP",
    lineItems: [],
    subtotal: 1999,
    discount: 0,
    shipping: 0,
    tax: 0,
    total: 1999,
    notices: [],
  }
}

function priced(): CheckoutDataSource {
  return { quote: (_selections: Selections) => Promise.resolve({ ok: true, quote: quoteOf() }) }
}

/** Never answers, so the checkout stays in the state before a total. */
function pending(): CheckoutDataSource {
  return { quote: () => new Promise(() => undefined) }
}

const Fields: PaymentSurface = ({ quote }) => (
  <div data-testid="fields">Card fields for {quote.total}</div>
)

function page(
  source: CheckoutDataSource,
  payment?: PaymentSurface,
  props: Record<string, unknown> = {},
): ReactElement {
  const Card = productCard.renderer
  const Pay = paymentElement.renderer

  return (
    <CheckoutProvider source={source} {...(payment === undefined ? {} : { payment })}>
      <Card
        node={nodeOf("checkout.product-card", { id: "prod" })}
        props={productCard.defaultProps}
        className="ck-card"
        mode="published"
      >
        {null as ReactNode}
      </Card>
      <Pay
        node={nodeOf("checkout.payment-element", { id: "pay" })}
        props={{ ...paymentElement.defaultProps, ...props }}
        className="ck-payment"
        mode="published"
      >
        {null as ReactNode}
      </Pay>
    </CheckoutProvider>
  )
}

describe("a checkout that can take money", () => {
  it("puts the payment fields on the page once there is a total", async () => {
    render(page(priced(), Fields))

    await waitFor(() => {
      expect(screen.getByTestId("fields")).toBeVisible()
    })
  })

  it("hands the surface the quote being paid, not the cart", async () => {
    render(page(priced(), Fields))

    await waitFor(() => {
      expect(screen.getByTestId("fields")).toHaveTextContent("1999")
    })
  })

  it("says nothing about being unavailable", async () => {
    render(page(priced(), Fields))

    await waitFor(() => {
      expect(screen.getByTestId("fields")).toBeVisible()
    })
    expect(screen.queryByText(/cannot take payments/i)).toBeNull()
  })
})

describe("a checkout that cannot", () => {
  it("says so explicitly rather than drawing an empty space", () => {
    render(page(priced()))

    expect(screen.getByText(/cannot take payments/i)).toBeVisible()
  })

  it("says so even while a total is on its way", () => {
    /*
     * The waiting state is for a checkout that will be able to take money.
     * One that never will should not borrow its words for a second.
     */
    render(page(pending()))

    expect(screen.getByText(/cannot take payments/i)).toBeVisible()
    expect(screen.queryByText(/appear once your order/i)).toBeNull()
  })

  it("lets the merchant say it in their own words", () => {
    render(page(priced(), undefined, { unavailableMessage: "Ring the shop to order." }))

    expect(screen.getByText("Ring the shop to order.")).toBeVisible()
  })

  it("is announced, because it appears without anybody acting", () => {
    render(page(priced()))

    expect(screen.getByRole("status")).toHaveTextContent(/cannot take payments/i)
  })
})

describe("a checkout that is still being priced", () => {
  it("says the fields are coming, not that they are impossible", () => {
    render(page(pending(), Fields))

    expect(screen.getByText(/appear once your order/i)).toBeVisible()
    expect(screen.queryByText(/cannot take payments/i)).toBeNull()
  })

  it("does not render the fields before there is a total to pay", () => {
    render(page(pending(), Fields))

    expect(screen.queryByTestId("fields")).toBeNull()
  })

  it("tells the two apart in the markup, not only in the words", () => {
    /*
     * A customer glancing at the page sees a colour before they read a
     * sentence. "It will be along in a moment" and "this shop cannot take
     * your money" look alike for exactly as long as nobody distinguishes
     * them.
     */
    const { container: waiting } = render(page(pending(), Fields))
    expect(waiting.querySelector(".ck-payment-waiting")).not.toBeNull()
    expect(waiting.querySelector(".ck-payment-unavailable")).toBeNull()

    const { container: unavailable } = render(page(pending()))
    expect(unavailable.querySelector(".ck-payment-unavailable")).not.toBeNull()
  })
})

describe("what the merchant can author", () => {
  it("labels the area", () => {
    render(page(priced(), Fields, { label: "How would you like to pay?" }))

    expect(screen.getByText("How would you like to pay?")).toBeVisible()
  })
})

describe("accessibility", () => {
  it("has none to answer for while it cannot take money", async () => {
    const { container } = render(page(priced()))

    await expectNoViolations(container)
  })

  it("has none while it waits", async () => {
    const { container } = render(page(pending(), Fields))

    await expectNoViolations(container)
  })
})
