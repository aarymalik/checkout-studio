import { stripeCall, type StripeOutcome } from "../client"

/**
 * Reading back a dispute, to find out where it has got to.
 *
 * § Order Creation's rule, applied to the one object whose state moves
 * while nobody is looking: "Never trust the webhook payload's amount —
 * retrieve it." A dispute is not an amount, but it is the same problem. An
 * event is a photograph, and § Disputes delivers two of them either side of
 * however long a merchant takes to answer — so a `charge.dispute.created`
 * redelivered after the dispute closed carries `needs_response` for a
 * dispute that is lost.
 *
 * Asking Stripe each time is what makes that harmless. Every delivery of
 * either event gets the same current answer, so the handler never has to
 * know which event it is holding, and `orderRepository.recordDispute` is
 * given a state rather than a verb.
 *
 * ## Stripe's own word for it, not ours
 *
 * The status comes back as Stripe writes it, exactly as `intents/retrieve`
 * returns an intent's. Stripe has seven of them and an order has four, and
 * deciding which is which is about our schema rather than about this
 * request — so it belongs with the handler that writes the order, next to
 * the rest of what an event means.
 *
 * ## On the merchant's account
 *
 * A direct charge is disputed on the account it was taken on. Asked
 * without the header, Stripe looks on the platform account and says there
 * is no such dispute.
 */

const DISPUTES_URL = "https://api.stripe.com/v1/disputes"

interface DisputeResponse {
  id?: unknown
  payment_intent?: unknown
  status?: unknown
}

export interface RetrievedDispute {
  id: string
  /**
   * The payment being disputed, or null.
   *
   * Null is a real answer rather than a fault: a charge created without an
   * intent is one of the merchant's own, taken some other way on an account
   * that is theirs to use, and there is no order of ours behind it.
   *
   * Read only as a string. Stripe sends the id unless the caller asked for
   * the object to be expanded, and nothing here asks.
   */
  paymentIntentId: string | null
  /**
   * Where the dispute is now, in Stripe's vocabulary.
   *
   * Lower case with underscores — `needs_response`, `warning_closed`,
   * `won`. Passed through rather than mapped, and never defaulted: the
   * handler turns it into an order's status, and a status invented here
   * would be written onto a financial record as though Stripe had said it.
   */
  status: string
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

export async function retrieveDispute(
  disputeId: string,
  account: string,
  secretKey: string,
): Promise<StripeOutcome<RetrievedDispute>> {
  const result = await stripeCall<DisputeResponse>("stripe.dispute.retrieve", {
    // Escaped rather than pasted into a path. The id arrives from a webhook,
    // and a webhook is something anybody can attempt to send.
    url: `${DISPUTES_URL}/${encodeURIComponent(disputeId)}`,
    method: "GET",
    secretKey,
    account,
  })

  if (!result.ok) return result

  const id = text(result.value.id)
  const status = text(result.value.status)

  /*
   * A 200 that does not describe a dispute. A refusal rather than a shape
   * filled in, because the status decides what gets written onto an order
   * and there is no value that safely stands for "Stripe did not say".
   */
  if (id === null || status === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not describe the dispute.",
    }
  }

  return {
    ok: true,
    value: { id, paymentIntentId: text(result.value.payment_intent), status },
  }
}
