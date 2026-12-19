import { z } from "zod"

import type { RetrievedIntent } from "../intents/retrieve"

/**
 * Deciding whether a payment may become an order.
 *
 * The four checks docs/stripe-integration.md § Order Creation asks for, in
 * one place and before anything is written: "status = succeeded,
 * amount_received = expected total, currency matches, metadata identifies a
 * page and revision we published. Any mismatch → PAYMENT_AMOUNT_MISMATCH,
 * critical, halt, alert."
 *
 * ## Both sides are ours
 *
 * The intent was retrieved from Stripe a moment ago, and the quote was
 * frozen on the session when the intent was created. Neither came from the
 * browser. What this is really checking is that they still agree — and
 * every way they can disagree is something that should never happen, which
 * is why none of them is recoverable by retrying and all of them stop the
 * order.
 *
 * ## Who it is for comes before what it cost
 *
 * The page and revision are checked before the money. Comparing an amount
 * across two different carts answers a question nobody asked: if this
 * payment belongs to another page, that it also happens to be for £100 is
 * not reassuring.
 *
 * ## The quote is read for what an order needs, not for everything it has
 *
 * A quote carries its signature, its expiry and its notices, and an order
 * is built from none of them. Parsing only what is used keeps this from
 * refusing a payment because a field it never reads changed shape.
 */

/** The parts of a line an order freezes. Named as `OrderItem` names them. */
const line = z.object({
  nodeId: z.string().min(1),
  kind: z.enum(["product", "bump", "shipping", "discount", "tax"]),
  label: z.string(),
  quantity: z.number().int().nonnegative(),
  unitAmount: z.number().int(),
  amount: z.number().int(),
})

const priced = z.object({
  currency: z.string().min(1),
  lineItems: z.array(line),
  subtotal: z.number().int(),
  discount: z.number().int(),
  shipping: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
})

/** What an order is built from: the quote, reduced to the parts it freezes. */
export type PricedCart = z.infer<typeof priced>

export interface ExpectedPayment {
  /** From the session the intent was created for. */
  pageId: string
  revisionId: string
  /** The quote frozen when the intent was created, as it came out of the row. */
  quote: unknown
}

export type PaymentMismatch =
  /** The stored quote is missing or not a quote. Nothing to compare against. */
  | "unpriced"
  /** Stripe does not call this payment succeeded. */
  | "unpaid"
  /** The intent says it was for another page. */
  | "page"
  /** Or another revision of it. */
  | "revision"
  | "currency"
  | "amount"

export type PaymentCheck =
  { ok: true; cart: PricedCart } | { ok: false; reason: PaymentMismatch; detail: string }

function refuse(reason: PaymentMismatch, detail: string): PaymentCheck {
  return { ok: false, reason, detail }
}

export function verifyPayment(intent: RetrievedIntent, expected: ExpectedPayment): PaymentCheck {
  const cart = priced.safeParse(expected.quote)

  if (!cart.success) {
    return refuse("unpriced", "The session has no quote an order can be built from.")
  }

  if (intent.status !== "succeeded") {
    return refuse("unpaid", `Stripe calls this payment ${intent.status}.`)
  }

  const pageId = intent.metadata["pageId"]
  const revisionId = intent.metadata["revisionId"]

  if (pageId !== expected.pageId) {
    return refuse("page", `The payment names page ${pageId ?? "nothing"}.`)
  }

  if (revisionId !== expected.revisionId) {
    return refuse("revision", `The payment names revision ${revisionId ?? "nothing"}.`)
  }

  /*
   * Stripe writes a currency in lower case and a quote carries whatever the
   * merchant set, so the comparison is between the same word written two
   * ways rather than between two currencies.
   */
  if (intent.currency.toLowerCase() !== cart.data.currency.toLowerCase()) {
    return refuse("currency", `Paid in ${intent.currency}, quoted in ${cart.data.currency}.`)
  }

  if (intent.amountReceived !== cart.data.total) {
    return refuse(
      "amount",
      `Received ${String(intent.amountReceived)}, quoted ${String(cart.data.total)}.`,
    )
  }

  return { ok: true, cart: cart.data }
}
