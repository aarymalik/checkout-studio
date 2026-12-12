import type { PaymentIntentResult, Stripe, StripeElements } from "@stripe/stripe-js"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { confirmPayment } from "./confirm"
import type { PaymentStart } from "./start"

/**
 * Taking the payment.
 *
 * Most of what is being checked here is an order: validate, then create the
 * intent, then confirm. Getting it wrong leaves stale intents behind and
 * spends a server call on every empty form, and neither shows up as a
 * failure anywhere.
 */

const sequence: string[] = []

const submit = vi.fn(async (): Promise<{ error?: undefined }> => {
  sequence.push("submit")

  return {}
})

const confirm = vi.fn(async (): Promise<PaymentIntentResult> => {
  sequence.push("confirm")

  return intentResult("succeeded")
})

const start = vi.fn(async (): Promise<PaymentStart> => {
  sequence.push("start")

  return { ok: true, clientSecret: "pi_1_secret" }
})

function intentResult(status: string): PaymentIntentResult {
  return { paymentIntent: { id: "pi_1", status } } as unknown as PaymentIntentResult
}

function input(): Parameters<typeof confirmPayment>[0] {
  return {
    stripe: { confirmPayment: confirm } as unknown as Stripe,
    elements: { submit } as unknown as StripeElements,
    start,
    returnUrl: "https://shop.example/thanks",
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  sequence.length = 0
  submit.mockImplementation(async () => {
    sequence.push("submit")

    return {}
  })
  start.mockImplementation(async () => {
    sequence.push("start")

    return { ok: true, clientSecret: "pi_1_secret" }
  })
  confirm.mockImplementation(async () => {
    sequence.push("confirm")

    return intentResult("succeeded")
  })
})

describe("the order of the three steps", () => {
  it("validates, then creates the intent, then confirms", async () => {
    await confirmPayment(input())

    expect(sequence).toEqual(["submit", "start", "confirm"])
  })

  it("asks the server for nothing when the form is not filled in", async () => {
    /*
     * The commonest failure there is. An intent minted before the customer
     * has typed a card number is a stale one left behind, and a server call
     * nobody needed.
     */
    submit.mockImplementation(async () => ({ error: { type: "validation_error" } }) as never)

    await confirmPayment(input())

    expect(start).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it("confirms nothing when the server would not start a payment", async () => {
    start.mockImplementation(
      async () => ({ ok: false, problem: { code: "stale", message: "Prices moved." } }) as never,
    )

    await confirmPayment(input())

    expect(confirm).not.toHaveBeenCalled()
  })
})

describe("what Stripe is asked to confirm", () => {
  it("is the mounted element against the secret the server just issued", async () => {
    await confirmPayment(input())

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        elements: expect.objectContaining({ submit }),
        clientSecret: "pi_1_secret",
      }),
    )
  })

  it("stays on the page unless the payment method insists on leaving it", async () => {
    // Redirecting everybody would put a full page load between pressing pay
    // and being told it worked, on the method most people use.
    await confirmPayment(input())

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ redirect: "if_required" }))
  })

  it("names where a method that does leave comes back to", async () => {
    await confirmPayment(input())

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmParams: { return_url: "https://shop.example/thanks" },
      }),
    )
  })
})

describe("a payment that worked", () => {
  it("is paid when it settled in the request", async () => {
    expect(await confirmPayment(input())).toEqual({ outcome: "paid", intentId: "pi_1" })
  })

  it("is pending when it was only accepted", async () => {
    /*
     * A bank debit comes back processing and is finished by a webhook. That
     * customer has not paid yet, and telling them they had would be a lie
     * by a hair.
     */
    confirm.mockImplementation(async () => intentResult("processing"))

    expect(await confirmPayment(input())).toEqual({ outcome: "pending", intentId: "pi_1" })
  })
})

describe("a payment that did not", () => {
  it("carries the card's own reason, in our words", async () => {
    confirm.mockImplementation(
      async () =>
        ({
          error: { type: "card_error", code: "card_declined", decline_code: "insufficient_funds" },
        }) as PaymentIntentResult,
    )

    expect(await confirmPayment(input())).toEqual({
      outcome: "failed",
      decline: {
        message: "Your card doesn't have enough funds. Try another card.",
        reason: "insufficient_funds",
      },
    })
  })

  it("treats any other intent state as a payment that did not happen", async () => {
    confirm.mockImplementation(async () => intentResult("requires_payment_method"))

    const confirmation = await confirmPayment(input())

    expect(confirmation).toEqual({
      outcome: "failed",
      decline: {
        message: "We could not take your payment. Nothing has been charged. Please try again.",
        reason: "requires_payment_method",
      },
    })
  })

  it("logs which state that was", async () => {
    confirm.mockImplementation(async () => intentResult("requires_action"))

    const confirmation = await confirmPayment(input())

    expect(confirmation).toMatchObject({ decline: { reason: "requires_action" } })
  })
})

describe("a form that is not filled in", () => {
  it("says so without a message of its own", async () => {
    /*
     * Stripe's element has already drawn one under the field that is wrong,
     * in the customer's language.
     */
    submit.mockImplementation(
      async () => ({ error: { type: "validation_error", code: "incomplete_number" } }) as never,
    )

    expect(await confirmPayment(input())).toEqual({
      outcome: "incomplete",
      reason: "incomplete_number",
    })
  })

  it("logs the error's type where Stripe sent no code", async () => {
    submit.mockImplementation(async () => ({ error: { type: "validation_error" } }) as never)

    expect(await confirmPayment(input())).toEqual({
      outcome: "incomplete",
      reason: "validation_error",
    })
  })
})

describe("a basket the server would not price", () => {
  it("passes the refusal through as it was given", async () => {
    // The same shape a quote's refusal takes, so a component showing one
    // does not need a second vocabulary for it.
    const problem = { code: "stale", message: "Prices have moved. Please review your order." }

    start.mockImplementation(async () => ({ ok: false, problem }) as never)

    expect(await confirmPayment(input())).toEqual({ outcome: "refused", problem })
  })
})
