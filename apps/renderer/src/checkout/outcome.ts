import type { PaymentOutcome } from "@checkout-studio/plugin-checkout"

import { genericDecline } from "./declines"

/**
 * What a payment intent's state means to a checkout.
 *
 * One definition, because a payment is read twice. It is read when
 * confirmation returns in the request, and read again when a customer comes
 * back from their bank — and a page that called the same intent paid in one
 * place and failed in the other would be worse than one that was wrong
 * consistently.
 *
 * Succeeded is the money taken. Processing is accepted and not settled: a
 * bank debit comes back this way and is finished by a webhook minutes or
 * days later, and telling that customer their payment went through would be
 * a lie by a hair.
 *
 * Everything else is a payment that did not happen — an action Stripe could
 * not complete, an intent back where it started, one that was cancelled. The
 * status is the reason because which one it was is the first thing anybody
 * reading the log will want, and the customer gets the bland sentence,
 * because none of those states is their fault or their business.
 */

export interface PaidIntent {
  id: string
  status: string
}

export function outcomeFor(intent: PaidIntent): PaymentOutcome {
  if (intent.status === "succeeded") return { outcome: "paid", intentId: intent.id }
  if (intent.status === "processing") return { outcome: "pending", intentId: intent.id }

  return { outcome: "failed", decline: genericDecline(intent.status) }
}
