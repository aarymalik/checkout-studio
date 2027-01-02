import { Errors } from "@checkout-studio/utils"

/**
 * Talking to Stripe.
 *
 * One place, because every call to Stripe wants the same things — the
 * platform key, a form-encoded body, a deadline, and the same reading of
 * what a failure means. Written against `fetch` rather than the Stripe SDK:
 * the whole of Connect is two requests, and a dependency the size of the SDK
 * earns its place when intents arrive and want its idempotency keys and
 * typed errors. Recorded in docs/phases.md so the decision is revisited
 * rather than inherited.
 *
 * ## Refused and unreachable are different answers
 *
 * A 4xx is Stripe understanding the request and saying no — a code already
 * used, a merchant who denied the authorization. The caller has to handle
 * that and usually has words for it, so it comes back as a value.
 *
 * A timeout, a dropped connection or a 5xx is not an answer at all. Nothing
 * is known about what happened at the far end, the caller can only give up
 * or try again, and those throw as the retryable infrastructure errors the
 * catalog already has.
 *
 * ## Reading is a GET, and that is not a detail
 *
 * Stripe's API answers a retrieval to a POST as well, treating it as an
 * update with no fields, which is why this worked for a while while being
 * wrong. It is still a write: it takes the write path, it counts against
 * the write rate limit, and on an object Stripe will not let you update it
 * is refused outright. A call that only wants to know something says so.
 *
 * ## Deadlines, because a hung call is worse than a failed one
 *
 * `fetch` waits as long as the socket stays open. A Stripe outage without a
 * deadline is every request in this process waiting on it, which is how one
 * slow dependency becomes an application that answers nothing.
 */

/** Long enough for a slow day at Stripe, short enough that nobody waits on it. */
const DEFAULT_TIMEOUT_MS = 10_000

export interface StripeCall {
  /** The full URL. Stripe has two hosts and the caller knows which it wants. */
  url: string
  /** `GET` to read something, which sends no body. Defaults to a write. */
  method?: "GET" | "POST"
  /** The platform's own key. Never a connected account's. */
  secretKey: string
  /** Sent form-encoded, which is the only body Stripe's API takes. */
  form?: Readonly<Record<string, string>>
  /** The connected account to act as, for the calls that act on one. */
  account?: string
  /**
   * Makes a repeat of this call return the first call's answer.
   *
   * Stripe remembers one for 24 hours, which is what turns a timeout into a
   * question rather than a second charge: a retry with the same key gets
   * the intent the first attempt created, whether or not its answer ever
   * reached us.
   */
  idempotencyKey?: string
  timeoutMs?: number
}

export type StripeOutcome<T> =
  | { ok: true; value: T }
  /** Stripe answered and refused. `code` is its own, when it sent one. */
  | { ok: false; status: number; code: string | null; message: string }

interface StripeRefusal {
  error?: { code?: unknown; message?: unknown; error_description?: unknown }
  error_description?: unknown
}

/**
 * A Stripe timestamp, which is seconds, as an instant.
 *
 * Null for anything unusable rather than a fallback to now. Both callers feed
 * a metric that measures a delay, and a missing stamp read as the current
 * moment reports zero — which is the one answer that makes a delay invisible.
 *
 * Shared because the two readings have to agree: `webhook_lag_ms` starts at an
 * event's stamp and `payment_duration_ms` ends at the same one, so a guard
 * written twice is a guard that can come to differ.
 */
export function stripeSeconds(value: unknown): Date | null {
  // The `typeof` narrows `unknown` for TypeScript; `Number.isInteger` is not a
  // type guard. At runtime it is redundant, being false for every non-number.
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return null

  return new Date(value * 1_000)
}

function refusalFrom(status: number, body: unknown): StripeOutcome<never> {
  const parsed = (typeof body === "object" && body !== null ? body : {}) as StripeRefusal

  /*
   * Two shapes. The API answers `{ error: { code, message } }`; OAuth
   * answers `{ error, error_description }`, where `error` is a string. A
   * reader expecting one and given the other reports nothing useful about
   * the most common failure there is.
   */
  const code = typeof parsed.error?.code === "string" ? parsed.error.code : null
  const message =
    (typeof parsed.error?.message === "string" ? parsed.error.message : null) ??
    (typeof parsed.error_description === "string" ? parsed.error_description : null) ??
    `Stripe refused the request with ${String(status)}`

  return { ok: false, status, code, message }
}

export async function stripeCall<T>(
  operation: string,
  call: StripeCall,
): Promise<StripeOutcome<T>> {
  const timeoutMs = call.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const method = call.method ?? "POST"
  const reading = method === "GET"

  const headers: Record<string, string> = { authorization: `Bearer ${call.secretKey}` }

  // Nothing is being sent, so saying what it is encoded as would be a
  // statement about a body that does not exist.
  if (!reading) headers["content-type"] = "application/x-www-form-urlencoded"

  if (call.account !== undefined) headers["stripe-account"] = call.account
  if (call.idempotencyKey !== undefined) headers["idempotency-key"] = call.idempotencyKey

  let response: Response

  try {
    response = await fetch(call.url, {
      method,
      headers,
      ...(reading ? {} : { body: new URLSearchParams(call.form ?? {}).toString() }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    /*
     * A deadline reached and a connection refused are both "we do not know",
     * and both are worth retrying — but they read differently in a log, and
     * somebody looking at one wants to know which it was.
     */
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw Errors.infrastructure.timeout(operation, timeoutMs)
    }

    throw Errors.infrastructure.network(operation)
  }

  /*
   * Read before the status is judged. Stripe says why in the body, and a
   * body left unread is a refusal reported as a number.
   */
  const body: unknown = await response.json().catch(() => null)

  if (response.status >= 500) throw Errors.infrastructure.serviceUnavailable("Stripe")

  if (!response.ok) return refusalFrom(response.status, body)

  /*
   * A success whose body could not be read is not a success. Returning the
   * null as a `T` would be the type lying, and the caller reaching into it
   * for a field crashes somewhere with nothing to say about Stripe — which
   * is how a proxy that answered 200 with an error page would surface.
   */
  if (body === null) {
    return { ok: false, status: response.status, code: null, message: "Stripe sent no answer." }
  }

  return { ok: true, value: body as T }
}
