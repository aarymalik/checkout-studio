import { stripeCall, type StripeOutcome } from "../client"

/**
 * Asking Stripe to send money back.
 *
 * docs/stripe-integration.md § Refunds, the one step in it that talks to
 * Stripe: `refunds.create({ payment_intent }, { stripeAccount,
 * idempotencyKey })`. Everything around it — who may ask, whether the
 * amount is allowed, what the order then says — belongs to the route, and
 * the status the order ends at belongs to the webhook.
 *
 * ## Against the payment, not the charge
 *
 * Stripe finds the charge from the intent, and the intent is what an order
 * is keyed on. Asking by charge would mean reading one off the order that
 * we never stored.
 *
 * ## Refunds come from the merchant's balance
 *
 * Direct charges settled to them, so the refund is created on their
 * account. "We never advance funds" is this header: without it Stripe would
 * look on the platform's account, find no such payment, and refuse.
 *
 * ## The caller brings the idempotency key
 *
 * Unlike an intent, there is no natural one. A quote is one-to-one with a
 * priced cart, so it keys an intent for free; two partial refunds of the
 * same amount on the same order are both legitimate, so nothing about the
 * refund itself says whether a second request is a retry or a second
 * refund. Only the caller knows, and it is the caller that must decide.
 *
 * ## A refusal after a 200 still means the money went
 *
 * Stripe creating the refund is what moves it, not us reading the answer.
 * So the one case below — a 200 we cannot make sense of — comes back as a
 * refusal that the caller must not read as "nothing happened". § Reconciliation
 * is what catches it: "Refund not reflected → warning, auto-correct."
 */

const REFUNDS_URL = "https://api.stripe.com/v1/refunds"

interface RefundResponse {
  id?: unknown
  status?: unknown
  amount?: unknown
}

/** Stripe's own three. A merchant's words are not one of them. */
export type RefundReason = "duplicate" | "fraudulent" | "requested_by_customer"

export interface CreateRefundInput {
  /** The payment to refund. Stripe finds the charge from it. */
  paymentIntentId: string
  /** The merchant's connected account, whose balance this comes out of. */
  account: string
  /** Minor units. Left out, Stripe refunds everything still outstanding. */
  amount?: number
  reason?: RefundReason
  /**
   * What makes two requests one refund.
   *
   * Chosen by the caller, because only the caller can tell a retry from a
   * second partial refund of the same amount.
   */
  idempotencyKey: string
}

export interface CreatedRefund {
  id: string
  /** `pending`, `succeeded`, `failed`, `canceled`, `requires_action`. */
  status: string
  /** What Stripe is actually sending back, in minor units. */
  amount: number
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

/** Whole minor units, and nothing else. */
function minorUnits(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export async function createRefund(
  input: CreateRefundInput,
  secretKey: string,
): Promise<StripeOutcome<CreatedRefund>> {
  const result = await stripeCall<RefundResponse>("stripe.refund.create", {
    url: REFUNDS_URL,
    secretKey,
    account: input.account,
    idempotencyKey: input.idempotencyKey,
    form: {
      payment_intent: input.paymentIntentId,
      /*
       * Absent rather than zero when the caller wants all of it. Stripe
       * reads a missing amount as "everything still outstanding", and a
       * literal zero as a refund of nothing.
       */
      ...(input.amount === undefined ? {} : { amount: String(input.amount) }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    },
  })

  if (!result.ok) return result

  const id = text(result.value.id)
  const amount = minorUnits(result.value.amount)

  if (id === null || amount === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      // Said this way on purpose: the refund may well exist.
      message: "Stripe did not describe the refund it was asked for.",
    }
  }

  return { ok: true, value: { id, amount, status: text(result.value.status) ?? "unknown" } }
}
