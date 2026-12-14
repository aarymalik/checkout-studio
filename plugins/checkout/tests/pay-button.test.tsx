import { act, render, screen, waitFor, within } from "@testing-library/react"
import type { ReactElement, ReactNode } from "react"
import { useEffect } from "react"
import { describe, expect, it, vi } from "vitest"

import { CheckoutProvider, useCheckout } from "../src/checkout/CheckoutProvider"
import type { Payer, PaymentOutcome, PaymentSurface } from "../src/checkout/payment"
import type { CheckoutDataSource, Quote } from "../src/checkout/source"
import { payButton } from "../src/components/pay-button/definition"
import { PAY_BUTTON_STYLES } from "../src/components/pay-button/styles"
import { paymentElement } from "../src/components/payment-element/definition"
import { expectNoViolations } from "./axe"
import { nodeOf } from "./support"

/**
 * Pay Button.
 *
 * The press is tested through the provider in `pay.test.tsx`. What this
 * component owns is the three states a customer sees — nothing to pay with,
 * paying, and whatever happened — and the two mechanisms that make the first
 * two unpressable, which are deliberately not the same mechanism.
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
  return { quote: () => Promise.resolve({ ok: true, quote: quoteOf() }) }
}

/** Never answers, so there is never a total. */
function unpriced(): CheckoutDataSource {
  return { quote: () => new Promise(() => undefined) }
}

const BASKET: readonly { nodeId: string; quantity: number }[] = [{ nodeId: "prod", quantity: 1 }]

const PAID: PaymentOutcome = { outcome: "paid", intentId: "pi_1" }

/** Fields that offer a way to pay as soon as they are on the page. */
function fieldsThat(payer: Payer): PaymentSurface {
  return function Fields({ register }): ReactElement {
    useEffect(() => register(payer), [register])

    return <div data-testid="fields" />
  }
}

/** Fields that never offer one, like Stripe.js still loading. */
const SilentFields: PaymentSurface = () => <div data-testid="fields" />

/** Offers a payer whatever else is on the page, unlike the component. */
function Registers(): ReactElement {
  const checkout = useCheckout()
  const register = checkout?.registerPayer

  useEffect(() => register?.(() => Promise.resolve(PAID)), [register])

  return <div data-testid="registered" />
}

/** The button on its own, for the states the Payment Element would hide. */
function Pressable(): ReactElement {
  const Pay = payButton.renderer

  return (
    <Pay
      node={nodeOf("checkout.pay-button", { id: "pay" })}
      props={payButton.defaultProps}
      className="ck-pay"
      mode="published"
    >
      {null as ReactNode}
    </Pay>
  )
}

/** Fields rendered past the Payment Element, so a quote is not required. */
function Mounted({ fields }: { fields: PaymentSurface }): ReactElement | null {
  const checkout = useCheckout()
  const Fields = fields

  if (checkout === null) return null

  return (
    <>
      <Fields
        quote={quoteOf()}
        selections={checkout.selections}
        register={checkout.registerPayer}
        report={checkout.reportPayment}
      />
      <p data-testid="total">{checkout.quote === null ? "none" : String(checkout.quote.total)}</p>
    </>
  )
}

/** Changes the cart, which is what asks for a new total. */
function Nudge(): ReactElement {
  const checkout = useCheckout()

  return (
    <button
      type="button"
      onClick={() => {
        checkout?.setQuantity("prod", 2)
      }}
    >
      Nudge
    </button>
  )
}

/** The button, inside a checkout that can or cannot be paid. */
function page(options: {
  fields: PaymentSurface
  source?: CheckoutDataSource
  props?: Record<string, unknown>
}): ReactElement {
  const Pay = payButton.renderer
  const Element = paymentElement.renderer

  return (
    <CheckoutProvider
      source={options.source ?? priced()}
      payment={options.fields}
      initialItems={BASKET}
    >
      <Element
        node={nodeOf("checkout.payment-element", { id: "pay-element" })}
        props={paymentElement.defaultProps}
        className="ck-payment"
        mode="published"
      >
        {null as ReactNode}
      </Element>
      <Pay
        node={nodeOf("checkout.pay-button", { id: "pay" })}
        props={{ ...payButton.defaultProps, ...options.props }}
        className="ck-pay"
        mode="published"
      >
        {null as ReactNode}
      </Pay>
    </CheckoutProvider>
  )
}

function button(): HTMLElement {
  return within(document.querySelector(".ck-pay") as HTMLElement).getByRole("button")
}

/*
 * Scoped to this component. The Payment Element above it is also a live
 * region — it is how a checkout that cannot take money says so — and an
 * unscoped query would find whichever came first in the document.
 */
function status(): HTMLElement {
  const area = document.querySelector(".ck-pay")

  if (area === null) throw new Error("the button was not rendered")

  return within(area as HTMLElement).getByRole("status")
}

async function press(): Promise<void> {
  await act(async () => {
    button().click()
  })
}

describe("before there is anything to pay with", () => {
  it("cannot be pressed at all", async () => {
    /*
     * A real `disabled` and not `aria-disabled`. There is nothing to pay
     * with yet, and the attribute is the only thing that stops a press from
     * a keyboard.
     *
     * Asserted after the total has arrived, not before. A button that is
     * disabled only until the quote lands is a button that goes live with
     * no card field on the page, and a test that read it too early would
     * call that correct.
     */
    render(page({ fields: SilentFields }))

    await waitFor(() => {
      expect(screen.getByTestId("fields")).toBeVisible()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(button()).toBeDisabled()
  })

  it("cannot be pressed while there is no total either", async () => {
    /*
     * A payer registered and nothing priced. Paying for a basket with no
     * quote is paying an amount nobody has agreed.
     *
     * Registered past the Payment Element rather than through it, because
     * that component draws no fields until there is a quote — which would
     * leave this test proving the component's gate instead of the button's.
     * The state is reachable without it: a quote that fails clears the
     * total and keeps the fields exactly where they were.
     */
    render(
      <CheckoutProvider source={unpriced()} payment={SilentFields} initialItems={BASKET}>
        <Registers />
        <Pressable />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("registered")).toBeVisible()
    })

    expect(button()).toBeDisabled()
  })

  it("still says what it is for", () => {
    render(page({ fields: SilentFields }))

    expect(button()).toHaveTextContent("Pay now")
  })
})

describe("once there is", () => {
  it("can be pressed", async () => {
    render(page({ fields: fieldsThat(() => Promise.resolve(PAID)) }))

    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
  })

  it("takes the payment when it is", async () => {
    const payer = vi.fn(() => Promise.resolve(PAID))

    render(page({ fields: fieldsThat(payer) }))
    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()

    expect(payer).toHaveBeenCalledTimes(1)
  })

  it("carries the merchant's own label", async () => {
    render(page({ fields: fieldsThat(() => Promise.resolve(PAID)), props: { label: "Buy it" } }))

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Buy it" })).toBeEnabled()
    })
  })
})

describe("while it is paying", () => {
  const forever = (): PaymentSurface => fieldsThat(() => new Promise(() => undefined))

  async function paying(): Promise<void> {
    render(page({ fields: forever() }))
    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()
  }

  it("is marked rather than disabled, so focus stays where it is", async () => {
    /*
     * A `disabled` attribute applied under somebody's finger moves focus to
     * the body, and doing that mid-payment loses the place of the one
     * person who most needs to keep it.
     */
    await paying()

    expect(button()).toHaveAttribute("aria-disabled", "true")
    expect(button()).not.toBeDisabled()
  })

  it("says it is working", async () => {
    await paying()

    expect(button()).toHaveAttribute("aria-busy", "true")
    expect(button()).toHaveTextContent("Taking payment")
  })

  it("keeps words in its accessible name throughout", async () => {
    // A spinner that replaced the label would leave a screen reader user
    // with a button that had silently become nameless mid-purchase.
    await paying()

    expect(screen.getByRole("button", { name: /taking payment/i })).toBeVisible()
  })

  it("cannot be pressed a second time", async () => {
    const payer = vi.fn(() => new Promise<PaymentOutcome>(() => undefined))

    render(page({ fields: fieldsThat(payer) }))
    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()
    await press()

    expect(payer).toHaveBeenCalledTimes(1)
  })
})

describe("a total that goes while the payment is in flight", () => {
  it("leaves the button exactly as it was, under the finger on it", async () => {
    /*
     * Reachable: another component changes the cart — an order bump
     * toggled, a quantity nudged — the re-quote fails, and a failed quote
     * keeps no total at all. Turning the attribute on at that moment would
     * move focus to the body in the middle of somebody's payment.
     */
    let asked = 0
    const source: CheckoutDataSource = {
      quote: () => {
        asked += 1

        return asked === 1
          ? Promise.resolve({ ok: true as const, quote: quoteOf() })
          : Promise.resolve({
              ok: false as const,
              problem: { code: "expired" as const, message: "Prices have moved." },
            })
      },
    }

    render(
      <CheckoutProvider
        source={source}
        payment={fieldsThat(() => new Promise(() => undefined))}
        initialItems={BASKET}
      >
        <Mounted fields={fieldsThat(() => new Promise(() => undefined))} />
        <Nudge />
        <Pressable />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()

    await act(async () => {
      screen.getByRole("button", { name: "Nudge" }).click()
    })
    await waitFor(() => {
      expect(screen.getByTestId("total")).toHaveTextContent("none")
    })

    expect(button()).not.toBeDisabled()
    expect(button()).toHaveAttribute("aria-disabled", "true")
  })
})

describe("what it says afterwards", () => {
  async function after(outcome: PaymentOutcome, props?: Record<string, unknown>): Promise<void> {
    render(
      page({ fields: fieldsThat(() => Promise.resolve(outcome)), ...(props ? { props } : {}) }),
    )
    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()
  }

  it("announces that the money was taken", async () => {
    await after(PAID)

    expect(status()).toHaveTextContent("Your payment is complete")
  })

  it("does not call a pending payment a complete one", async () => {
    /*
     * A bank debit is accepted first and settles later. Telling that
     * customer their payment went through would be a lie by a hair.
     */
    await after({ outcome: "pending", intentId: "pi_1" })

    expect(status()).toHaveTextContent("being processed")
  })

  it("says what the card said, in the words the mapping chose", async () => {
    await after({
      outcome: "failed",
      decline: { message: "That card has expired.", reason: "expired_card" },
    })

    expect(status()).toHaveTextContent("That card has expired.")
  })

  it("says what the server said about the basket", async () => {
    await after({
      outcome: "refused",
      problem: { code: "expired", message: "Prices have moved. Please review your order." },
    })

    expect(status()).toHaveTextContent("Prices have moved")
  })

  it("says nothing at all about a form that is not filled in", async () => {
    /*
     * Stripe's element has already drawn a message under the field that is
     * wrong, in the customer's language. A second sentence over here is
     * noise to somebody who has one field left to fill in.
     */
    await after({ outcome: "incomplete", reason: "incomplete_number" })

    expect(status()).toHaveTextContent("")
    expect(status().textContent).toBe("")
  })

  it("does not mark a payment that worked", async () => {
    await after(PAID)

    expect(status().className).not.toContain("ck-pay-failed")
  })

  it("marks a failure as one, in more than colour", async () => {
    await after({
      outcome: "failed",
      decline: { message: "That card has expired.", reason: "expired_card" },
    })

    expect(status().className).toContain("ck-pay-failed")
  })

  it("can be pressed again, because a retry is the customer's", async () => {
    const payer = vi
      .fn<Payer>()
      .mockResolvedValueOnce({
        outcome: "failed",
        decline: { message: "That card has expired.", reason: "expired_card" },
      })
      .mockResolvedValueOnce(PAID)

    render(page({ fields: fieldsThat(payer) }))
    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()
    await press()

    expect(payer).toHaveBeenCalledTimes(2)
  })
})

describe("a payment the checkout did not start", () => {
  it("is shown like any other, because that is what it is", async () => {
    /*
     * A customer back from their bank arrives at a page that has just
     * loaded. Nothing was pressed and no payer ran, and the answer still
     * has to reach the person looking at it.
     */
    function Reporting(): ReactElement {
      const checkout = useCheckout()
      const report = checkout?.reportPayment

      useEffect(() => {
        report?.({ outcome: "paid", intentId: "pi_1" })
      }, [report])

      return <div />
    }

    render(
      <CheckoutProvider source={priced()} payment={SilentFields} initialItems={BASKET}>
        <Reporting />
        <Pressable />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(status()).toHaveTextContent("Your payment is complete")
    })
  })

  it("says what went wrong where it went wrong", async () => {
    function Reporting(): ReactElement {
      const checkout = useCheckout()
      const report = checkout?.reportPayment

      useEffect(() => {
        report?.({
          outcome: "failed",
          decline: { message: "That card has expired.", reason: "expired_card" },
        })
      }, [report])

      return <div />
    }

    render(
      <CheckoutProvider source={priced()} payment={SilentFields} initialItems={BASKET}>
        <Reporting />
        <Pressable />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(status()).toHaveTextContent("That card has expired.")
    })
    expect(status().className).toContain("ck-pay-failed")
  })
})

describe("a live region that was always there", () => {
  it("is in the document before there is anything to say", () => {
    // A region added at the moment it has something to say is a region
    // nothing was listening to.
    render(page({ fields: SilentFields }))

    expect(status()).toBeInTheDocument()
  })
})

describe("the form it might be inside", () => {
  it("is never submitted by pressing pay", async () => {
    /*
     * A checkout page usually has a form provider around it. A submit
     * button inside one posts the form, so the default type would make
     * pressing pay both take the money and submit a half-filled address.
     */
    render(page({ fields: fieldsThat(() => Promise.resolve(PAID)) }))

    await waitFor(() => {
      expect(button()).toBeEnabled()
    })

    expect(button()).toHaveAttribute("type", "button")
  })
})

describe("how an unpressable button looks", () => {
  it("does not look exactly like a working one", () => {
    /*
     * Setting a background colour means the browser's own disabled
     * rendering never applies. Without a rule of our own the button is
     * indistinguishable from a pressable one, which is how it first
     * shipped — the gallery screenshot is what showed it.
     */
    expect(PAY_BUTTON_STYLES["button:disabled"]).toBeDefined()
    expect(PAY_BUTTON_STYLES["button:disabled"]).not.toEqual(PAY_BUTTON_STYLES["button"])
  })
})

describe("accessibility", () => {
  it("has no violations before there is anything to pay with", async () => {
    const { container } = render(page({ fields: SilentFields }))

    await expectNoViolations(container)
  })

  it("has none while paying", async () => {
    const { container } = render(page({ fields: fieldsThat(() => new Promise(() => undefined)) }))

    await waitFor(() => {
      expect(button()).toBeEnabled()
    })
    await press()

    await expectNoViolations(container)
  })
})
