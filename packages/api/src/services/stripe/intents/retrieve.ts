import { stripeCall, type StripeOutcome } from "../client"

/**
 * Reading back the intent a customer paid against.
 *
 * docs/stripe-integration.md § Order Creation opens with it: "RETRIEVE the
 * intent from Stripe. Never trust the webhook payload's amount — retrieve
 * it." The event is proof that something happened; this is what says what.
 *
 * ## Why the payload is not enough, when it is signed
 *
 * The signature proves Stripe wrote the bytes. It does not make them
 * current. An event is a photograph: by the time a retry of it arrives, a
 * payment may have been refunded, a dispute opened, or the intent
 * cancelled, and an order created from the photograph would record a sale
 * that no longer exists. Retrieving is also what makes out-of-order
 * delivery harmless, since every delivery asks the same question and gets
 * the same current answer.
 *
 * ## On the merchant's account
 *
 * Direct charges mean the intent lives on their account, not ours. Asked
 * for without the header, Stripe looks on the platform account and answers
 * that there is no such intent — which would read as a customer paying for
 * something that was never created.
 *
 * ## What comes back is what step 14 checks
 *
 * The status, the amount actually received, the currency, and the metadata
 * that says which page and quote this was. Every field is read defensively:
 * these arrive from another company's API, and a missing `amount_received`
 * read as `undefined` is a comparison against a total that passes for being
 * neither greater nor less.
 */

const INTENTS_URL = "https://api.stripe.com/v1/payment_intents"

interface IntentResponse {
  id?: unknown
  status?: unknown
  amount_received?: unknown
  currency?: unknown
  metadata?: unknown
}

export interface RetrievedIntent {
  id: string
  /** `succeeded`, `requires_action`, `canceled` — Stripe's own word for it. */
  status: string
  /**
   * What was actually taken, in minor units.
   *
   * Not `amount`, which is what the intent asked for. A partial capture or
   * a multicapture flow can leave the two different, and the one an order
   * may be created against is the money that arrived.
   */
  amountReceived: number
  /** Lower case, as Stripe writes it. */
  currency: string
  /** `pageId`, `revisionId` and `quoteId`, when the intent carries them. */
  metadata: Readonly<Record<string, string>>
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

/**
 * Whole minor units, and nothing else.
 *
 * `null` for a missing or unreadable amount rather than zero. Zero is a
 * real amount that a comparison would accept as an answer, and "Stripe did
 * not tell us" has to be distinguishable from "nothing was taken".
 */
function minorUnits(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** Only the string pairs. Stripe's metadata is strings, and anything else is not ours. */
function metadata(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {}

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  )
}

export async function retrieveIntent(
  intentId: string,
  account: string,
  secretKey: string,
): Promise<StripeOutcome<RetrievedIntent>> {
  const result = await stripeCall<IntentResponse>("stripe.intent.retrieve", {
    // Escaped rather than pasted into a path. The id arrives from a webhook,
    // and a webhook is something anybody can attempt to send.
    url: `${INTENTS_URL}/${encodeURIComponent(intentId)}`,
    method: "GET",
    secretKey,
    account,
  })

  if (!result.ok) return result

  const id = text(result.value.id)
  const status = text(result.value.status)
  const currency = text(result.value.currency)
  const amountReceived = minorUnits(result.value.amount_received)

  /*
   * A 200 that does not describe a payment. Treated as a refusal rather
   * than filled in with defaults, because every default here is a number
   * or a word that step 14 would go on to compare against a real total.
   */
  if (id === null || status === null || currency === null || amountReceived === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not describe the payment.",
    }
  }

  return {
    ok: true,
    value: { id, status, amountReceived, currency, metadata: metadata(result.value.metadata) },
  }
}
