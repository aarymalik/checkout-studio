import { webhookEventRepository } from "@checkout-studio/database"

import type { StripeEvent } from "./event"

/**
 * Giving a recorded event to whatever knows what to do with it.
 *
 * Step 8 of docs/stripe-integration.md § Verification Pipeline — the part
 * that happens after the 200 has gone back. Everything before it was about
 * deciding whether the event is real; this is the only part that acts.
 *
 * ## The handlers are passed in
 *
 * They need the platform key and a clock, and this package has neither.
 * The application builds the map, which also keeps the list of what we
 * actually handle in one readable place rather than spread across a switch.
 *
 * ## An unhandled type is left alone, not marked done
 *
 * Stripe sends more kinds of event than we subscribe to, and a type nothing
 * handles has not been processed. Writing `processed` on it would be a lie
 * that two later things believe: the retry queue, which would stop looking
 * at it, and the reconciliation job, which counts what we think we have
 * dealt with. Left at `received`, the row says exactly what is true —
 * nobody has done anything with this — and the handler map stays the single
 * place that decides what that means.
 *
 * ## A handler that throws fails the row rather than the request
 *
 * There is no request left to fail: Stripe has its 200. The error goes onto
 * the row, where a retry can find it, and the reason is kept as words
 * because by the time anybody reads it the stack is meaningless.
 */

export type WebhookHandler = (event: StripeEvent) => Promise<void>

/** Keyed by Stripe's event type, exactly as it arrives. */
export type WebhookHandlers = Readonly<Record<string, WebhookHandler>>

export type DispatchOutcome =
  /** A handler ran and returned. */
  | "processed"
  /** Nothing handles this type. The row is untouched. */
  | "unhandled"
  /** A handler threw. The row carries why. */
  | "failed"

export async function dispatch(
  event: StripeEvent,
  handlers: WebhookHandlers,
  now: Date,
): Promise<DispatchOutcome> {
  /*
   * `Object.hasOwn`, because the type comes from outside and a plain object
   * inherits `toString` — an event of type `constructor` would otherwise
   * find a handler that is not one.
   */
  if (!Object.hasOwn(handlers, event.type)) return "unhandled"

  const handler = handlers[event.type]
  if (handler === undefined) return "unhandled"

  try {
    await handler(event)
  } catch (error) {
    await webhookEventRepository.markFailed(
      event.id,
      error instanceof Error ? error.message : String(error),
    )

    return "failed"
  }

  await webhookEventRepository.markProcessed(event.id, now)

  return "processed"
}
