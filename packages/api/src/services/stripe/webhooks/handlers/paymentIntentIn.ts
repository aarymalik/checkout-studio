import { objectIdIn } from "./payload"

/**
 * The payment a delivery is about, when it is about one.
 *
 * `WebhookEvent.stripePaymentIntentId` is filled from this. The column is two
 * layers below, in `packages/database`, which has no business knowing that
 * Stripe puts an intent's own id in `data.object.id` and a charge's intent one
 * level further down — so the extraction lives here, where every other piece
 * of Stripe's shape already does.
 *
 * ## Only `payment_intent.*`
 *
 * Those are the deliveries whose `data.object` *is* the intent, and
 * `payment_intent.succeeded` is the one event in the whole map that writes an
 * order. docs/stripe-integration.md § Reconciliation asks exactly one question
 * of this column — is a delivery that would create this order still coming —
 * and no other event type can answer it.
 *
 * A charge or dispute delivery names its intent at
 * `data.object.payment_intent`, and is deliberately left null. Filling it in
 * would be a second extraction to get right and keep right, for a question no
 * caller asks; the day one does, this is where it goes.
 */
const PREFIX = "payment_intent."

export function paymentIntentIn(type: string, payload: Record<string, unknown>): string | null {
  if (!type.startsWith(PREFIX)) return null

  return objectIdIn(payload)
}
