import { metrics } from "@checkout-studio/observability"
import type { Quote } from "@checkout-studio/types"

import { stripeCall, type StripeOutcome } from "../client"

/**
 * Creating the payment intent a customer pays against.
 *
 * docs/stripe-integration.md chose Connect Standard with **direct charges**,
 * so the intent is created on the merchant's own account rather than ours.
 * They are the merchant of record, the funds settle to them, and the
 * disputes are theirs. The whole of that choice is one header.
 *
 * ## The amount is the server's, every time
 *
 * It comes from a quote this server signed and has just priced again. The
 * browser has no say in it and sends no amount at any point — the quote it
 * presents is checked and recomputed before anything here is called.
 *
 * ## The idempotency key is the quote
 *
 * One quote, one intent. A customer who presses pay twice, or a network
 * that swallowed the first answer, gets back the intent the first attempt
 * created rather than a second one — and a second intent is a second
 * authorization against somebody's card.
 *
 * The quote id is the right key because it is already one-to-one with a
 * priced cart: change anything in the basket and a new quote is issued, so
 * a new key follows without anybody having to remember to mint one.
 *
 * ## Only the client secret goes back
 *
 * Stripe's intent carries the charge, the payment method, the customer and
 * the account. The browser needs exactly one field of it, so exactly one
 * field leaves this function — along with the id and status, which the
 * server keeps.
 */

const INTENTS_URL = "https://api.stripe.com/v1/payment_intents"

interface IntentResponse {
  id?: unknown
  client_secret?: unknown
  status?: unknown
}

export interface CreateIntentInput {
  /** Verified, unexpired, and priced again this second. */
  quote: Quote
  /** The merchant's connected account. The charge is created on it. */
  account: string
  /** Recorded on the intent so a dispute can be answered. */
  pageId: string
  revisionId: string
}

export interface CreatedIntent {
  id: string
  /** The one field the browser is given. */
  clientSecret: string
  status: string
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

export async function createIntent(
  input: CreateIntentInput,
  secretKey: string,
): Promise<StripeOutcome<CreatedIntent>> {
  const result = await stripeCall<IntentResponse>("stripe.intent.create", {
    url: INTENTS_URL,
    secretKey,
    account: input.account,
    idempotencyKey: input.quote.quoteId,
    form: {
      amount: String(input.quote.total),
      currency: input.quote.currency.toLowerCase(),
      /*
       * What lets the Payment Element offer whatever the merchant has
       * enabled in their own dashboard, rather than a list we would have to
       * keep in step with it.
       */
      "automatic_payment_methods[enabled]": "true",
      /*
       * docs/stripe-integration.md: metadata carries pageId, revisionId and
       * quoteId. The revision is the one a dispute is answered with — it
       * says exactly what the customer was looking at — which is why a
       * revision an order references is never pruned.
       */
      "metadata[pageId]": input.pageId,
      "metadata[revisionId]": input.revisionId,
      "metadata[quoteId]": input.quote.quoteId,
    },
  })

  if (!result.ok) return result

  const id = text(result.value.id)
  const clientSecret = text(result.value.client_secret)

  /*
   * A 200 with nothing to pay against. Treated as a refusal rather than
   * returned with empty strings, which would reach the browser as a
   * Payment Element that silently never mounts.
   */
  if (id === null || clientSecret === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not return an intent that can be paid.",
    }
  }

  /*
   * Counted on a created intent and not on a refused one. This is the
   * denominator the P1 rule on payment failures is a percentage of, and a
   * creation Stripe would not accept produced nothing anybody could attempt to
   * pay — counting it would dilute the rate with attempts that never reached a
   * card. A Stripe outage at this step is already the refusal's own business.
   */
  metrics.increment("payment_intent_total", { currency: input.quote.currency.toLowerCase() })

  return {
    ok: true,
    value: { id, clientSecret, status: text(result.value.status) ?? "unknown" },
  }
}
