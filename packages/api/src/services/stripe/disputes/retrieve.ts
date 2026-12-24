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
  reason?: unknown
  evidence_details?: unknown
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
  /**
   * Why the bank says the money should come back, in Stripe's vocabulary.
   *
   * Underscored — `fraudulent`, `product_not_received`. Validated like the
   * status rather than defaulted: Stripe always sends one, so a 200 without
   * it is not a dispute Stripe is describing, and a word invented here would
   * go into what a merchant is told about their own money.
   */
  reason: string
  /**
   * When Stripe stops accepting evidence, or null.
   *
   * Null is a real answer: an inquiry can have no deadline, and
   * `evidence_details` need not be there at all. Not validated for that
   * reason — unlike the status and the reason, nothing is written or said
   * wrongly by its absence, and the notice simply promises no date.
   */
  evidenceDueBy: Date | null
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

/**
 * The evidence deadline, read out of `evidence_details`.
 *
 * Stripe sends it as whole seconds. Anything else — a missing block, a
 * missing or non-numeric `due_by`, a figure outside what a Date can hold —
 * is read as "no deadline" rather than refused, because the notice is
 * written either way and a wrong date would be worse than none.
 */
function dueBy(value: unknown): Date | null {
  if (typeof value !== "object" || value === null) return null

  const seconds = (value as Record<string, unknown>)["due_by"]

  // Not a number at all: a numeric string or a boolean would otherwise
  // multiply into a perfectly plausible date.
  if (typeof seconds !== "number" || seconds <= 0) return null

  const at = new Date(seconds * 1000)

  // NaN, Infinity, and any figure too large for a Date all land here.
  return Number.isNaN(at.getTime()) ? null : at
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
  const reason = text(result.value.reason)

  /*
   * A 200 that does not describe a dispute. A refusal rather than a shape
   * filled in, because the status decides what gets written onto an order,
   * the reason goes into what a merchant is told about their own money, and
   * there is no value that safely stands for "Stripe did not say".
   */
  if (id === null || status === null || reason === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not describe the dispute.",
    }
  }

  return {
    ok: true,
    value: {
      id,
      paymentIntentId: text(result.value.payment_intent),
      status,
      reason,
      evidenceDueBy: dueBy(result.value.evidence_details),
    },
  }
}
