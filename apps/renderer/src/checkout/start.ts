import type { Quote, QuoteProblem, Selections } from "@checkout-studio/types"

/**
 * Asking the server to start a payment.
 *
 * The browser presents the quote it was given and the basket it believes it
 * priced, and gets back a client secret or a reason it cannot have one. It
 * sends no amount: the server verifies the quote's signature and prices the
 * cart again before it creates anything.
 *
 * ## Every refusal is the same shape as a quote's
 *
 * A payment that cannot start is almost always a basket that needs pricing
 * again — the price moved, the quote aged out, the last of a coupon went.
 * Reporting those in the shape the rest of the checkout already speaks
 * means a component showing one does not need a second vocabulary.
 *
 * ## It is not retried here
 *
 * The intent is idempotent on its quote at the server, so a retry is safe —
 * but whether to retry is the customer's, through a button they press. A
 * payment that silently tried again would be a second spinner for the same
 * card and no way to stop it.
 */

const ENDPOINT = "/api/checkout/intent"

interface Answer {
  clientSecret?: string
  problem?: QuoteProblem
  error?: string
}

export type PaymentStart = { ok: true; clientSecret: string } | { ok: false; problem: QuoteProblem }

export interface StartPaymentInput {
  pageId: string
  /**
   * Whatever the source has, which is possibly nothing.
   *
   * Only the server knows whether a session exists, so a payment without
   * one is sent and refused rather than guessed at here. It cannot happen
   * in practice — a quote is what the fields are drawn for and every quote
   * carries the session it was signed against — and inventing copy for a
   * state that cannot be reached is worse than letting the refusal speak.
   */
  sessionId: string | undefined
  quote: Quote
  selections: Selections
}

function problemFor(status: number, message: string | undefined): QuoteProblem {
  if (status === 404) {
    return { code: "unavailable", message: message ?? "This checkout is no longer available." }
  }

  return { code: "unknown", message: message ?? "We could not start your payment just now." }
}

export async function startPayment(
  input: StartPaymentInput,
  signal?: AbortSignal,
): Promise<PaymentStart> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    ...(signal === undefined ? {} : { signal }),
  })

  /*
   * A body that is not JSON is a proxy or a gateway answering instead of
   * us, and there is nothing in it worth showing.
   */
  const answer = await (response.json() as Promise<Answer>).catch((): Answer => ({}))

  if (response.ok && answer.clientSecret !== undefined && answer.clientSecret !== "") {
    return { ok: true, clientSecret: answer.clientSecret }
  }

  /*
   * The server's own problem when it sent one. It knows which of the
   * several things that can be wrong actually was.
   */
  if (answer.problem !== undefined) return { ok: false, problem: answer.problem }

  return { ok: false, problem: problemFor(response.status, answer.error) }
}
