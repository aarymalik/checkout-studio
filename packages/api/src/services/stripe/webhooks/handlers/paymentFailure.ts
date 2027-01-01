/**
 * Why a payment did not go through, in the one distinction that matters.
 *
 * docs/observability.md § Alerting puts two rules on failed payments and they
 * pull in opposite directions:
 *
 * ```
 * Payment processing failures   non-decline failures (errors, not issuer
 *                               declines) > 2% over 10 min        P1
 * Decline rate anomaly          issuer declines > 2x the 7-day
 *                               baseline over 30 min              P2
 * ```
 *
 * A card the bank refused is ordinary business and belongs in a baseline. A
 * Stripe error, or ours, means payments are broken and pages on-call at
 * whatever hour it is. Counting both as "failed" would either wake somebody
 * for a run of insufficient funds or bury a real outage inside them.
 *
 * ## Why this is a label and not a query
 *
 * § Checkout & Payments specifies `payment_failed_total{decline_code}`, one
 * label. A monitoring query could in principle sort the values out itself —
 * "everything except this list of codes is an error" — but the list would live
 * in a dashboard, and every new code Stripe invents would silently land on the
 * wrong side of a P1 alert. The judgement is Stripe knowledge, so it belongs
 * where the rest of the Stripe knowledge is, which is here.
 *
 * So the counter carries `outcome` as well, and the alerts read one label
 * each rather than maintaining a list.
 */

/**
 * declined — the issuer or the card refused it. Normal, and the P2 baseline.
 * errored — something broke. Not the customer's doing, and the P1 rule.
 * unverified — a bank challenge that was not completed.
 */
export type FailureOutcome = "declined" | "errored" | "unverified"

export interface PaymentFailure {
  /** Stripe's own word for it, or `unknown` when it did not say. */
  code: string
  outcome: FailureOutcome
}

/**
 * The codes that mean a card or its issuer said no.
 *
 * From docs/error-handling.md § Decline Mapping, which is the shared list this
 * and the customer-facing copy both read. `processing_error` is in that table
 * and deliberately not in this set: "Something went wrong processing your
 * card" is not a refusal, and treating it as one would hide exactly the
 * failure the P1 rule exists to catch.
 */
const DECLINES: ReadonlySet<string> = new Set([
  "card_declined",
  "insufficient_funds",
  "expired_card",
  "incorrect_cvc",
  "incorrect_number",
  "invalid_expiry_month",
  "invalid_expiry_year",
  "invalid_cvc",
  "invalid_number",
])

/**
 * A challenge the customer did not finish.
 *
 * Neither a refusal nor a fault. Counting it as an error would page on-call
 * for people who closed the tab on their bank's verification screen, which is
 * ordinary and common; counting it as a decline would put it in a baseline it
 * does not belong in, since no issuer has refused anything.
 */
const UNVERIFIED = "authentication_required"

/** Stripe nests the reason under the intent. Read defensively, as ever. */
function errorIn(payload: Record<string, unknown>): Record<string, unknown> | null {
  const data = payload["data"]
  if (typeof data !== "object" || data === null) return null

  const object = (data as Record<string, unknown>)["object"]
  if (typeof object !== "object" || object === null) return null

  const failure = (object as Record<string, unknown>)["last_payment_error"]
  if (typeof failure !== "object" || failure === null) return null

  return failure as Record<string, unknown>
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

/**
 * What a `payment_intent.payment_failed` delivery says went wrong.
 *
 * A payload that says nothing usable is `errored` with the code `unknown`,
 * which is the conservative direction: a failure we cannot classify is one
 * somebody should look at, and the alternative — filing it as a decline — is
 * how a broken integration disappears into a baseline.
 *
 * `decline_code` is preferred over `code` when Stripe sends both, because
 * `card_declined` is the same word for every refusal there is and
 * `insufficient_funds` is the one worth counting separately.
 */
export function classifyFailure(payload: Record<string, unknown>): PaymentFailure {
  const failure = errorIn(payload)

  if (failure === null) return { code: "unknown", outcome: "errored" }

  const declineCode = text(failure["decline_code"])
  const code = text(failure["code"])
  const reported = declineCode ?? code

  if (reported === null) return { code: "unknown", outcome: "errored" }

  if (reported === UNVERIFIED) return { code: reported, outcome: "unverified" }

  /*
   * A decline Stripe named with a code this build has never heard of is still
   * a decline: `card_declined` is in the set, and the more specific
   * `decline_code` beside it is how the issuer elaborated. Classifying on the
   * broad code and reporting the narrow one is what keeps a new Stripe
   * decline reason out of the P1 alert.
   */
  if (DECLINES.has(reported) || (code !== null && DECLINES.has(code))) {
    return { code: reported, outcome: "declined" }
  }

  return { code: reported, outcome: "errored" }
}
