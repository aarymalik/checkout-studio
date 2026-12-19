import { stripeConnectionRepository } from "@checkout-studio/database"

import { fetchAccount } from "../../connect/exchange"
import type { StripeEvent } from "../event"

/**
 * Keeping what a merchant can do up to date.
 *
 * `account.updated` in docs/stripe-integration.md § Handled Events —
 * "refresh capabilities and requirements" — and the half of Phase 13 step 2
 * that has been waiting for an endpoint to arrive on. A merchant who
 * finishes onboarding, loses a capability or has requirements added changes
 * nothing at our end until somebody looks, and until then a checkout either
 * refuses payments it could take or offers payments it cannot.
 *
 * ## The account is retrieved, not read out of the event
 *
 * "A webhook tells you an event occurred. Retrieving the object tells you
 * what is true now." The payload is authentic — the signature proved that —
 * but it is a photograph of a moment that may already have passed.
 *
 * That is also the whole of how out-of-order delivery is handled here.
 * Stripe does not promise order, and two updates arriving backwards would
 * otherwise leave the older one's capabilities in place for good. Since
 * every delivery retrieves the account as it is now, the last one to run
 * writes what is currently true, whichever order they came in.
 *
 * ## A refusal is raised rather than swallowed
 *
 * Stripe declining to describe an account we hold a connection for is worth
 * somebody looking at: the row is marked failed with the reason on it, and
 * the retry that follows is free. A merchant who deauthorized us is a
 * different event with its own handler, not something to infer from a 404.
 */

export interface AccountSyncOptions {
  /** The platform's own key. Connect Standard needs no merchant's. */
  secretKey: string
  now: Date
}

export async function handleAccountUpdated(
  event: StripeEvent,
  options: AccountSyncOptions,
): Promise<void> {
  /*
   * The route refuses an event with no account before anything is recorded,
   * so this cannot happen through the endpoint. Loud rather than silent
   * because the only way here is a caller that skipped that check.
   */
  if (event.account === null) {
    throw new Error(`Event ${event.id} is about no connected account`)
  }

  const account = await fetchAccount(event.account, options.secretKey)

  if (!account.ok) {
    throw new Error(`Stripe would not describe ${event.account}: ${account.message}`)
  }

  await stripeConnectionRepository.syncAccount(account.value, options.now)
}
