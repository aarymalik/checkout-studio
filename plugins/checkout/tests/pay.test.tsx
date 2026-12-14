import { act, render, screen, waitFor } from "@testing-library/react"
import type { ReactElement } from "react"
import { useEffect } from "react"
import { describe, expect, it, vi } from "vitest"

import { CheckoutProvider, useCheckout } from "../src/checkout/CheckoutProvider"
import type { Payer, PaymentOutcome, PaymentSurface } from "../src/checkout/payment"
import type { CheckoutDataSource, Quote, Selections } from "../src/checkout/source"
import { paymentElement } from "../src/components/payment-element/definition"
import { nodeOf } from "./support"

/**
 * Pressing pay.
 *
 * The checkout knows how to take a payment and nothing about how one is
 * taken. What is being checked is that seam: that a surface can offer a way
 * to pay and take it back, that a press reaches it exactly once, and that
 * every answer it can give arrives somewhere a button can read it.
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

const PAID: PaymentOutcome = { outcome: "paid", intentId: "pi_1" }

/** These tests are about the registration, not what is in the basket. */
const EMPTY: Selections = { items: [], bumps: [] }

/** Fields that offer a way to pay as soon as they are on the page. */
function fieldsThat(payer: Payer): PaymentSurface {
  return function Fields({ register }): ReactElement {
    useEffect(() => register(payer), [register])

    return <div data-testid="fields" />
  }
}

/** Fields whose payer can be swapped, to see a remount. */
function Registrar({
  register,
  payer,
}: {
  register: (payer: Payer) => () => void
  payer: Payer
}): ReactElement {
  useEffect(() => register(payer), [register, payer])

  return <div data-testid="fields" />
}

/** Fields that never offer one, like Stripe.js still loading. */
const SilentFields: PaymentSurface = () => <div data-testid="fields" />

/**
 * Two sets of fields, either of which can be on the page.
 *
 * `both` then `second` is the transition that matters: the arriving fields
 * register before the leaving fields clean up, which is what React does when
 * one component mounts and another unmounts rather than when one is updated.
 */
const first = vi.fn(() => Promise.resolve(PAID))
const second = vi.fn(() => Promise.resolve(PAID))

function Swapped({ which }: { which: "first" | "both" | "second" | "neither" }): ReactElement {
  return (
    <CheckoutProvider source={priced()} payment={SilentFields}>
      <Pair which={which} />
      <Button />
    </CheckoutProvider>
  )
}

function Pair({ which }: { which: "first" | "both" | "second" | "neither" }): ReactElement | null {
  const state = useCheckout()

  if (state === null) return null

  return (
    <>
      {which === "first" || which === "both" ? (
        <Registrar register={state.registerPayer} payer={first} />
      ) : null}
      {which === "second" || which === "both" ? (
        <Registrar register={state.registerPayer} payer={second} />
      ) : null}
    </>
  )
}

/** A button, as one would be written against the checkout it is inside. */
function Button(): ReactElement {
  const checkout = useCheckout()

  return (
    <>
      <button type="button" disabled={checkout?.canPay !== true} onClick={() => checkout?.pay()}>
        Pay
      </button>
      {/*
        A caller that does not check whether there is anything to pay with.
        Merchants write them: an enter key in a form, a styled div, a theme's
        own button wired to the checkout. The disabled one above cannot be
        clicked at all, so it cannot stand in for this.
      */}
      <button type="button" onClick={() => checkout?.pay()}>
        Pay regardless
      </button>
      <p data-testid="paying">{checkout?.paying === true ? "paying" : "idle"}</p>
      <p data-testid="outcome">{JSON.stringify(checkout?.paymentOutcome ?? null)}</p>
    </>
  )
}

/**
 * The fields, mounted through the provider rather than beside it, so the
 * registration is the real one.
 *
 * Declared here and not inside the helper below. A component declared inside
 * another is a new type on every render, so React unmounts and remounts the
 * whole subtree each time — which hides the very ordering these tests are
 * about, and did.
 */
function Mounted({ fields }: { fields: PaymentSurface }): ReactElement | null {
  const state = useCheckout()
  const Fields = fields

  if (state === null) return null

  return (
    <Fields
      quote={quoteOf()}
      selections={EMPTY}
      register={state.registerPayer}
      report={state.reportPayment}
    />
  )
}

function checkout(payment: PaymentSurface): ReactElement {
  return (
    <CheckoutProvider source={priced()} payment={payment}>
      <Mounted fields={payment} />
      <Button />
    </CheckoutProvider>
  )
}

async function press(): Promise<void> {
  await act(async () => {
    screen.getByRole("button", { name: "Pay" }).click()
  })
}

describe("whether a checkout can be paid at all", () => {
  it("cannot until the fields have offered a way", () => {
    /*
     * Stripe.js is a few hundred kilobytes and arrives a moment after the
     * page. A button pressable before then is a button that does nothing,
     * which somebody presses twice.
     */
    render(checkout(SilentFields))

    expect(screen.getByRole("button", { name: "Pay" })).toBeDisabled()
  })

  it("can once they have", async () => {
    render(checkout(fieldsThat(() => Promise.resolve(PAID))))

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
  })

  it("cannot again once the fields have gone", async () => {
    const { rerender } = render(<Swapped which="first" />)

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })

    rerender(<Swapped which="neither" />)

    expect(screen.getByRole("button", { name: "Pay" })).toBeDisabled()
  })
})

describe("pressing pay", () => {
  it("reaches the fields' own way of taking a payment", async () => {
    const payer = vi.fn(() => Promise.resolve(PAID))

    render(checkout(fieldsThat(payer)))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(payer).toHaveBeenCalledTimes(1)
  })

  it("reaches it once however fast somebody presses twice", async () => {
    /*
     * Two presses in the same tick both see a `paying` that is still false,
     * and the second one would be a second charge.
     */
    const payer = vi.fn(() => new Promise<PaymentOutcome>(() => undefined))

    render(checkout(fieldsThat(payer)))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await act(async () => {
      const button = screen.getByRole("button", { name: "Pay" })

      button.click()
      button.click()
    })

    expect(payer).toHaveBeenCalledTimes(1)
  })

  it("does nothing at all where there is nothing to pay with", async () => {
    /*
     * The button is disabled, so this is the press that arrives anyway —
     * from a keyboard, from an enter key in a form, from a merchant who
     * styled a div. Calling a payer that is not there would throw inside
     * somebody's click handler.
     */
    const thrown: unknown[] = []
    const record = (event: ErrorEvent): void => {
      thrown.push(event.error)
    }

    window.addEventListener("error", record)
    render(checkout(SilentFields))
    await act(async () => {
      screen.getByRole("button", { name: "Pay regardless" }).click()
    })
    window.removeEventListener("error", record)

    expect(thrown).toEqual([])
    expect(screen.getByTestId("paying")).toHaveTextContent("idle")
  })

  it("says it is paying while the answer is awaited", async () => {
    render(checkout(fieldsThat(() => new Promise(() => undefined))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("paying")).toHaveTextContent("paying")
  })

  it("stops saying so once it is answered", async () => {
    render(checkout(fieldsThat(() => Promise.resolve(PAID))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("paying")).toHaveTextContent("idle")
  })
})

describe("the answer", () => {
  it("is whatever the fields said it was", async () => {
    render(checkout(fieldsThat(() => Promise.resolve(PAID))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("outcome")).toHaveTextContent('"outcome":"paid"')
  })

  it("carries a refusal through as the fields gave it", async () => {
    const refused: PaymentOutcome = {
      outcome: "refused",
      problem: { code: "expired", message: "Prices have moved." },
    }

    render(checkout(fieldsThat(() => Promise.resolve(refused))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("outcome")).toHaveTextContent("Prices have moved.")
  })

  it("is cleared while a new attempt runs", async () => {
    /*
     * A decline left on screen during a second attempt tells somebody their
     * card was refused and that we are charging it anyway.
     */
    const payer = vi
      .fn<Payer>()
      .mockResolvedValueOnce({
        outcome: "failed",
        decline: { message: "That card has expired.", reason: "expired_card" },
      })
      .mockImplementationOnce(() => new Promise(() => undefined))

    render(checkout(fieldsThat(payer)))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()
    expect(screen.getByTestId("outcome")).toHaveTextContent("expired")

    await press()

    expect(screen.getByTestId("outcome")).toHaveTextContent("null")
  })

  it("says nothing was charged when the fields threw instead of answering", async () => {
    /*
     * Somebody else's code, and the ordinary cause is a connection that went
     * mid-payment. The customer needs to know nothing was taken.
     */
    render(checkout(fieldsThat(() => Promise.reject(new Error("fetch failed")))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("outcome")).toHaveTextContent("Nothing has been charged")
  })

  it("logs what the failure actually was", async () => {
    render(checkout(fieldsThat(() => Promise.reject(new Error("fetch failed")))))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(screen.getByTestId("outcome")).toHaveTextContent("fetch failed")
  })

  it("can be pressed again after one that threw", async () => {
    const payer = vi
      .fn<Payer>()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(PAID)

    render(checkout(fieldsThat(payer)))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()
    await press()

    expect(payer).toHaveBeenCalledTimes(2)
  })
})

describe("one set of fields replacing another", () => {
  it("leaves a checkout that can still be paid", async () => {
    /*
     * The order that matters: the arriving fields register before the
     * leaving fields clean up. React runs cleanup first when one component
     * is updated, but not when one mounts and another unmounts — which is
     * what a swapped surface, or a second Payment Element on a page the
     * validator has not caught, actually does.
     *
     * Clearing unconditionally would leave a checkout that cannot be paid
     * with fields sitting there ready to pay.
     */
    const { rerender } = render(<Swapped which="first" />)

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })

    rerender(<Swapped which="both" />)
    rerender(<Swapped which="second" />)

    expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
  })

  it("pays through the fields that are still there", async () => {
    const { rerender } = render(<Swapped which="first" />)

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })

    rerender(<Swapped which="both" />)
    rerender(<Swapped which="second" />)
    await press()

    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
  })
})

describe("the Payment Element on a real page", () => {
  it("hands the surface the checkout's own basket", async () => {
    const Pay = paymentElement.renderer
    const Showing: PaymentSurface = ({ selections }) => (
      <p data-testid="basket">{JSON.stringify(selections.items)}</p>
    )

    render(
      <CheckoutProvider
        source={priced()}
        payment={Showing}
        initialItems={[{ nodeId: "prod", quantity: 2 }]}
      >
        <Pay
          node={nodeOf("checkout.payment-element", { id: "pay" })}
          props={paymentElement.defaultProps}
          className="ck-payment"
          mode="published"
        >
          {null}
        </Pay>
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("basket")).toHaveTextContent('"quantity":2')
    })
  })

  it("hands the surface a way to report a payment it did not start", async () => {
    /*
     * A customer back from their bank. The surface is the half that can ask
     * the processor what happened, and this component is what connects it
     * to the checkout that shows the answer.
     */
    const Pay = paymentElement.renderer
    const Reporting: PaymentSurface = ({ report }) => {
      useEffect(() => {
        report({ outcome: "paid", intentId: "pi_returned" })
      }, [report])

      return <div />
    }

    function Showing(): ReactElement {
      const state = useCheckout()

      return <p data-testid="outcome">{JSON.stringify(state?.paymentOutcome ?? null)}</p>
    }

    render(
      <CheckoutProvider
        source={priced()}
        payment={Reporting}
        initialItems={[{ nodeId: "prod", quantity: 1 }]}
      >
        <Pay
          node={nodeOf("checkout.payment-element", { id: "pay" })}
          props={paymentElement.defaultProps}
          className="ck-payment"
          mode="published"
        >
          {null}
        </Pay>
        <Showing />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(screen.getByTestId("outcome")).toHaveTextContent("pi_returned")
    })
  })

  it("hands the surface the checkout's own registration", async () => {
    /*
     * Through the component rather than past it. The surface is given
     * `register` by whatever renders it, and this is the thing that renders
     * it — a test that wired the two together itself would pass with the
     * component wiring nothing.
     */
    const Pay = paymentElement.renderer
    const payer = vi.fn(() => Promise.resolve(PAID))

    render(
      <CheckoutProvider
        source={priced()}
        payment={fieldsThat(payer)}
        /* A cart with something in it, because the component draws no fields
           until there is a total and the provider buys no total for an empty
           basket. */
        initialItems={[{ nodeId: "prod", quantity: 1 }]}
      >
        <Pay
          node={nodeOf("checkout.payment-element", { id: "pay" })}
          props={paymentElement.defaultProps}
          className="ck-payment"
          mode="published"
        >
          {null}
        </Pay>
        <Button />
      </CheckoutProvider>,
    )

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled()
    })
    await press()

    expect(payer).toHaveBeenCalledTimes(1)
  })
})
