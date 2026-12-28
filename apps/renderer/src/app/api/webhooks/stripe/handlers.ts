import {
  handleAccountUpdated,
  handleChargeDispute,
  handleChargeRefunded,
  handlePaymentCanceled,
  handlePaymentFailed,
  handlePaymentRequiresAction,
  handlePaymentSucceeded,
  senderFor,
} from "@checkout-studio/api"
import type { DisputeHandlerOptions, WebhookHandlers } from "@checkout-studio/api"

import { getEnv } from "../../../../env"

/**
 * What this application knows how to do with a Connect event.
 *
 * Its own module because two routes need the same map: the endpoint Stripe
 * delivers to, and the one that drives the retry. A retry is only a retry if
 * it dispatches against exactly what the first attempt did — a second map
 * that had drifted would quietly make every retry of a type it had lost into
 * a delivery nothing handles.
 *
 * It is also the readable list of what we actually subscribe to, which is
 * worth having in one place rather than spread across a switch.
 */

/**
 * The key, and the way a merchant is told their money was taken back.
 *
 * The sender is built here because the credential is the application's: a
 * package may not read the environment, per docs/monorepo-structure.md. A
 * placeholder key writes the message to the log, which is what a fresh clone
 * does and what production is no longer allowed to.
 */
function disputeOptions(): DisputeHandlerOptions {
  const env = getEnv()

  return {
    secretKey: env.STRIPE_SECRET_KEY,
    email: senderFor(env.RESEND_API_KEY, env.EMAIL_FROM),
  }
}

/** What we know how to do, bound to the key and the clock they need. */
export function handlersFor(now: Date): WebhookHandlers {
  return {
    "account.updated": (event) =>
      handleAccountUpdated(event, { secretKey: getEnv().STRIPE_SECRET_KEY, now }),
    "payment_intent.succeeded": (event) =>
      handlePaymentSucceeded(event, { secretKey: getEnv().STRIPE_SECRET_KEY, now }),
    // No key and no clock: these three only move the session the payment
    // belongs to, which needs neither.
    "payment_intent.payment_failed": handlePaymentFailed,
    "payment_intent.requires_action": handlePaymentRequiresAction,
    "payment_intent.canceled": handlePaymentCanceled,
    "charge.refunded": (event) =>
      handleChargeRefunded(event, { secretKey: getEnv().STRIPE_SECRET_KEY }),
    // Both of § Disputes' events, because the handler retrieves the dispute
    // and so does not need to know which of them woke it. The sender goes to
    // both for the same reason: whether a merchant is told is decided by the
    // state the dispute turns out to be in, not by the name of the event.
    "charge.dispute.created": (event) => handleChargeDispute(event, disputeOptions()),
    "charge.dispute.closed": (event) => handleChargeDispute(event, disputeOptions()),
  }
}
