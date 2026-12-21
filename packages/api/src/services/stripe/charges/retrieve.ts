import { stripeCall, type StripeOutcome } from "../client"

/**
 * Reading back a charge, to find out what has come back out of it.
 *
 * § Order Creation's rule is about money and a refund is money: "Never
 * trust the webhook payload's amount — retrieve it." The same reasoning as
 * `intents/retrieve.ts` and the same consequence — an event is a
 * photograph, and a `charge.refunded` redelivered an hour later carries the
 * figure as it was rather than as it is. Asking Stripe each time is what
 * makes out-of-order delivery harmless, since every delivery gets the same
 * current answer.
 *
 * ## The charge rather than the intent
 *
 * Refunds are made against a charge and only a charge counts them, so the
 * intent has no `amount_refunded` to read. One GET here gives both the
 * running total and the intent it belongs to, which is what an order is
 * keyed on.
 *
 * ## On the merchant's account
 *
 * Direct charges live there, not on ours. Asked without the header, Stripe
 * looks on the platform account and says there is no such charge.
 */

const CHARGES_URL = "https://api.stripe.com/v1/charges"

interface ChargeResponse {
  id?: unknown
  payment_intent?: unknown
  amount_refunded?: unknown
  currency?: unknown
}

export interface RetrievedCharge {
  id: string
  /**
   * The payment this charge settled, or null.
   *
   * Null is a real answer rather than a fault: a charge created without an
   * intent is one of the merchant's own, made some other way on an account
   * that is theirs to use, and there is no order of ours behind it.
   *
   * Read only as a string. Stripe sends the id unless the caller asked for
   * the object to be expanded, and nothing here asks.
   */
  paymentIntentId: string | null
  /**
   * Everything refunded on this charge, in minor units.
   *
   * A running total across every refund, which is what makes recording it
   * idempotent. Zero is a real answer — a `charge.refunded` whose refund
   * was then itself reversed — so a missing figure is a refusal instead.
   */
  amountRefunded: number
  /** Lower case, as Stripe writes it. */
  currency: string
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

/** Whole minor units, and nothing else. Null says Stripe did not tell us. */
function minorUnits(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export async function retrieveCharge(
  chargeId: string,
  account: string,
  secretKey: string,
): Promise<StripeOutcome<RetrievedCharge>> {
  const result = await stripeCall<ChargeResponse>("stripe.charge.retrieve", {
    // Escaped rather than pasted into a path. The id arrives from a webhook,
    // and a webhook is something anybody can attempt to send.
    url: `${CHARGES_URL}/${encodeURIComponent(chargeId)}`,
    method: "GET",
    secretKey,
    account,
  })

  if (!result.ok) return result

  const id = text(result.value.id)
  const currency = text(result.value.currency)
  const amountRefunded = minorUnits(result.value.amount_refunded)

  /*
   * A 200 that does not describe a charge. A refusal rather than a figure
   * filled in, because the figure is written straight onto an order and a
   * zero would read as "nothing has come back" instead of "Stripe did not
   * say".
   */
  if (id === null || currency === null || amountRefunded === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not describe the charge.",
    }
  }

  return {
    ok: true,
    value: {
      id,
      paymentIntentId: text(result.value.payment_intent),
      amountRefunded,
      currency,
    },
  }
}
