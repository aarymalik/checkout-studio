import { defaultTheme } from "@checkout-studio/schema"
import type { CheckoutTheme } from "@checkout-studio/schema"
import type { Quote } from "@checkout-studio/types"
import type { Stripe } from "@stripe/stripe-js"
import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { paymentFields } from "./PaymentFields"
import type { PaymentFieldsConfig } from "./PaymentFields"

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
  })
}

describe("before there is anything to type into", () => {
  it("says the fields are coming rather than showing an empty box", () => {
    const Fields = fieldsFor()

    render(<Fields quote={quoteOf()} register={register} />)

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

    render(<Fields quote={quoteOf()} register={register} />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })

    expect(screen.getByRole("status").textContent).toMatch(/loading/i)
  })

  it("says so plainly when Stripe will not load at all", async () => {
    const Fields = fieldsFor(loader(null))

    await withStripe(<Fields quote={quoteOf()} register={register} />)

    expect(screen.getByRole("status").textContent).toMatch(/could not load/i)
  })
})

describe("once Stripe is there", () => {
  it("builds the element for the quote's total, in deferred mode", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf(4999)} register={register} />)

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

    await withStripe(<Fields quote={quoteOf()} register={register} />)

    expect(load).toHaveBeenCalledWith("pk_test_123", { stripeAccount: "acct_merchant" })
  })

  it("dresses it in the merchant's theme", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf()} register={register} />)

    const options = elements.mock.calls[0]?.[0] as
      { appearance?: { variables?: Record<string, string> } } | undefined

    expect(options?.appearance?.variables?.["colorPrimary"]).toBe("#2563EB")
  })

  it("stops saying anything about waiting", async () => {
    const Fields = fieldsFor()

    await withStripe(<Fields quote={quoteOf()} register={register} />)

    expect(screen.queryByRole("status")).toBeNull()
  })
})

describe("when the basket changes", () => {
  it("updates the element rather than replacing it", async () => {
    const Fields = fieldsFor()
    const { rerender } = await withStripe(<Fields quote={quoteOf(1999)} register={register} />)

    rerender(<Fields quote={quoteOf(2498)} register={register} />)

    expect(update).toHaveBeenCalledWith({ amount: 2498 })
    expect(destroy).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("keeps what the customer has typed, which is why it updates", async () => {
    // A rebuilt element empties a half-filled card field because somebody
    // added a gift wrap.
    const Fields = fieldsFor()
    const { rerender } = await withStripe(<Fields quote={quoteOf(1999)} register={register} />)

    rerender(<Fields quote={quoteOf(2498)} register={register} />)
    rerender(<Fields quote={quoteOf(2997)} register={register} />)

    expect(mountEl).toHaveBeenCalledTimes(1)
  })
})

describe("leaving the page", () => {
  it("takes the element down with it", async () => {
    const Fields = fieldsFor()
    const { unmount } = await withStripe(<Fields quote={quoteOf()} register={register} />)

    unmount()

    expect(destroy).toHaveBeenCalled()
  })
})
