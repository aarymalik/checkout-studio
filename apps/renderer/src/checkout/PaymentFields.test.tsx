import { defaultTheme } from "@checkout-studio/schema"
import type { CheckoutTheme } from "@checkout-studio/schema"
import type { Quote, Selections } from "@checkout-studio/types"
import type { Stripe } from "@stripe/stripe-js"
import type { Payer, PaymentOutcome } from "@checkout-studio/plugin-checkout"
import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { paymentFields } from "./PaymentFields"
import type { PaymentFieldsConfig } from "./PaymentFields"
import type { ConfirmInput } from "./confirm"
import { confirmPayment } from "./confirm"
import { startPayment } from "./start"

vi.mock("./confirm", () => ({
  confirmPayment: vi.fn((_input: ConfirmInput): Promise<PaymentOutcome> =>
    Promise.resolve({ outcome: "paid", intentId: "pi_1" }),
  ),
}))

vi.mock("./start", () => ({
  startPayment: vi.fn(() => Promise.resolve({ ok: true, clientSecret: "pi_1_secret" })),
}))

/**
 * Stripe's own fields, inside the merchant's page.
 *
 * Nothing here loads Stripe. What is being checked is the conversation with
 * it: that the element is built in deferred mode for the quote's total, that
 * a changed total updates rather than replaces it, and that a customer is
 * told something at every point before there is anything to type into.
 */

/*
 * The real default rather than a hand-rolled partial. A fixture missing a
 * branch of the theme tests the fixture, and the appearance reads several.
 */
const THEME: CheckoutTheme = {
  ...defaultTheme,
  colors: { ...defaultTheme.colors, primary: "#2563EB" },
}

/**
 * The registration every surface is handed. These tests are about the fields
 * Stripe draws; what a checkout does with a registered payer is tested in
 * the plugin, where the checkout is.
 */
const register = (): (() => void) => () => undefined

/** Records what the fields offer the checkout. */
const registered = vi.fn<(payer: Payer) => () => void>(() => unregister)
const unregister = vi.fn()

/** These tests are about the fields, not about what is in the basket. */
const SELECTIONS: Selections = { items: [{ nodeId: "prod", quantity: 1 }], bumps: [] }

/**
 * The part of the configuration every test shares and none is about: which
 * page is being paid for, where the session comes from, and where a
 * redirect would return to.
 */
const WIRING = {
  pageId: "page_1",
  sessionId: (): string => "ses_1",
  returnUrl: "https://shop.example/checkout",
}

function quoteOf(total = 1999): Quote {
  return { quoteId: "qt_1", currency: "GBP", total } as unknown as Quote
}

const mountEl = vi.fn()
const destroy = vi.fn()
const create = vi.fn(() => ({ mount: mountEl, destroy }))
const update = vi.fn()
const elements = vi.fn((_options?: unknown) => ({ create, update }))

/** Stripe.js as the loader would eventually hand it over. */
function stripe(): unknown {
  return { elements }
}

/** Resolves on the loader's own timer, which the tests drive. */
function loader(result: unknown = stripe()): NonNullable<PaymentFieldsConfig["load"]> {
  return vi.fn(() => Promise.resolve(result as Stripe | null))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
})

afterEach(() => {
  /*
   * Explicit, because this app's Vitest setup does not register Testing
   * Library's automatic cleanup — without it every render stays in the
   * document and the second test finds two of everything.
   */
  cleanup()
  vi.useRealTimers()
})

/** Renders and runs the loader's delay, so Stripe arrives. */
async function withStripe(node: React.ReactElement): Promise<ReturnType<typeof render>> {
  const result = render(node)

  await act(async () => {
    // Async, so the loader's promise is flushed between timer callbacks.
    await vi.advanceTimersByTimeAsync(4_000)
  })

  return result
}

function fieldsFor(load = loader(), delayMs = 10) {
  return paymentFields({
    publishableKey: "pk_test_123",
    account: "acct_merchant",
    theme: THEME,
    scheme: "light",
    delayMs,
    load,
    ...WIRING,
  })
}

describe("before there is anything to type into", () => {
  it("says the fields are coming rather than showing an empty box", () => {
    const Fields = fieldsFor()

    render(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    expect(screen.getByRole("status").textContent).toMatch(/will appear here/i)
  })

  it("says so while Stripe is on its way", async () => {
    /*
     * A loader that never settles, rather than one raced against a timer.
     * The state being described is the one between asking for Stripe.js and
     * getting it, and the only way to hold a test inside it is to not
     * finish.
     */
    const Fields = fieldsFor(vi.fn(() => new Promise<Stripe | null>(() => undefined)))

    render(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })

    expect(screen.getByRole("status").textContent).toMatch(/loading/i)
  })

  it("says so plainly when Stripe will not load at all", async () => {
    const Fields = fieldsFor(loader(null))

    await withStripe(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    expect(screen.getByRole("status").textContent).toMatch(/could not load/i)
  })
})

describe("once Stripe is there", () => {
  it("builds the element for the quote's total, in deferred mode", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf(4999)} register={register} selections={SELECTIONS} />)

    expect(elements).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "payment", amount: 4999, currency: "gbp" }),
    )
    expect(create).toHaveBeenCalledWith("payment")
    expect(mountEl).toHaveBeenCalled()
  })

  it("loads Stripe.js against the merchant's account, not the platform's", async () => {
    /*
     * Direct charges live or die on this. Without the account, Stripe.js
     * talks to the platform, and the element would collect a card for the
     * wrong merchant of record.
     */
    const load = loader()
    const Fields = fieldsFor(load)

    await withStripe(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    expect(load).toHaveBeenCalledWith("pk_test_123", { stripeAccount: "acct_merchant" })
  })

  it("dresses it in the merchant's theme", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    const options = elements.mock.calls[0]?.[0] as
      { appearance?: { variables?: Record<string, string> } } | undefined

    expect(options?.appearance?.variables?.["colorPrimary"]).toBe("#2563EB")
  })

  it("stops saying anything about waiting", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf()} register={register} selections={SELECTIONS} />)

    expect(screen.queryByRole("status")).toBeNull()
  })
})

describe("when the basket changes", () => {
  it("updates the element rather than replacing it", async () => {
    const Fields = fieldsFor()
    const { rerender } = await withStripe(
      <Fields quote={quoteOf(1999)} register={register} selections={SELECTIONS} />,
    )

    rerender(<Fields quote={quoteOf(2498)} register={register} selections={SELECTIONS} />)

    expect(update).toHaveBeenCalledWith({ amount: 2498 })
    expect(destroy).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("keeps what the customer has typed, which is why it updates", async () => {
    // A rebuilt element empties a half-filled card field because somebody
    // added a gift wrap.
    const Fields = fieldsFor()
    const { rerender } = await withStripe(
      <Fields quote={quoteOf(1999)} register={register} selections={SELECTIONS} />,
    )

    rerender(<Fields quote={quoteOf(2498)} register={register} selections={SELECTIONS} />)
    rerender(<Fields quote={quoteOf(2997)} register={register} selections={SELECTIONS} />)

    expect(mountEl).toHaveBeenCalledTimes(1)
  })
})

describe("leaving the page", () => {
  it("takes the element down with it", async () => {
    const Fields = fieldsFor()
    const { unmount } = await withStripe(
      <Fields quote={quoteOf()} register={register} selections={SELECTIONS} />,
    )

    unmount()

    expect(destroy).toHaveBeenCalled()
  })
})

describe("offering the checkout a way to pay", () => {
  it("offers nothing before there is a card field to pay from", () => {
    /*
     * A payer registered earlier is one a Submit Button could press with no
     * fields on the page to collect from.
     */
    const Fields = fieldsFor()

    render(<Fields quote={quoteOf()} register={registered} selections={SELECTIONS} />)

    expect(registered).not.toHaveBeenCalled()
  })

  it("offers one once the element is mounted", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf()} register={registered} selections={SELECTIONS} />)

    expect(registered).toHaveBeenCalledTimes(1)
  })

  it("takes it back when the fields go", async () => {
    const Fields = fieldsFor()
    const { unmount } = await withStripe(
      <Fields quote={quoteOf()} register={registered} selections={SELECTIONS} />,
    )

    unmount()

    expect(unregister).toHaveBeenCalled()
  })
})

describe("the payer it offers", () => {
  /** Renders, waits for Stripe, and returns what was registered. */
  async function payerFor(
    quote = quoteOf(),
    selections = SELECTIONS,
  ): Promise<{
    payer: Payer
    rerender: (node: React.ReactElement) => void
    Fields: ReturnType<typeof fieldsFor>
  }> {
    const Fields = fieldsFor()
    const { rerender } = await withStripe(
      <Fields quote={quote} register={registered} selections={selections} />,
    )
    const payer = registered.mock.calls[0]?.[0]

    if (payer === undefined) throw new Error("nothing was registered")

    return { payer, rerender, Fields }
  }

  it("confirms through the element that was mounted", async () => {
    const { payer } = await payerFor()

    await payer()

    expect(confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        stripe: expect.objectContaining({ elements }),
        elements: expect.objectContaining({ create }),
      }),
    )
  })

  it("names where a redirect comes back to", async () => {
    const { payer } = await payerFor()

    await payer()

    expect(confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({ returnUrl: "https://shop.example/checkout" }),
    )
  })

  it("asks the server for a secret with the page, the session and the quote", async () => {
    const { payer } = await payerFor(quoteOf(4999))

    await payer()
    const input = vi.mocked(confirmPayment).mock.calls[0]?.[0]

    await input?.start()

    expect(startPayment).toHaveBeenCalledWith({
      pageId: "page_1",
      sessionId: "ses_1",
      quote: expect.objectContaining({ total: 4999 }),
      selections: SELECTIONS,
    })
  })

  it("sends the basket as it is when pay is pressed, not as it was", async () => {
    /*
     * The press arrives long after the fields mounted — somebody adds a
     * gift wrap and then pays. A payer closing over the first render's
     * props would ask the server to price a basket nobody has.
     */
    const changed: Selections = { items: [{ nodeId: "prod", quantity: 3 }], bumps: ["bump"] }
    const { payer, rerender, Fields } = await payerFor()

    rerender(<Fields quote={quoteOf(5997)} register={registered} selections={changed} />)
    await payer()
    const input = vi.mocked(confirmPayment).mock.calls[0]?.[0]

    await input?.start()

    expect(startPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        selections: changed,
        quote: expect.objectContaining({ total: 5997 }),
      }),
    )
  })

  it("reads the session when the payment starts, not when the fields were built", async () => {
    /*
     * The first quote is what issues a session, and these fields are built
     * before it arrives. A value captured at build time would be undefined
     * for the whole life of the page.
     */
    /*
     * A holder rather than a `let`, so the closure below reads it later
     * rather than capturing what it was.
     */
    const session: { id?: string } = {}

    const Fields = paymentFields({
      publishableKey: "pk_test_123",
      account: "acct_merchant",
      theme: THEME,
      scheme: "light",
      delayMs: 10,
      load: loader(),
      pageId: "page_1",
      sessionId: () => session.id,
      returnUrl: "https://shop.example/checkout",
    })

    await withStripe(<Fields quote={quoteOf()} register={registered} selections={SELECTIONS} />)
    session.id = "ses_later"

    const payer = registered.mock.calls[0]?.[0]

    await payer?.()
    const input = vi.mocked(confirmPayment).mock.calls[0]?.[0]

    await input?.start()

    expect(startPayment).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "ses_later" }))
  })
})
