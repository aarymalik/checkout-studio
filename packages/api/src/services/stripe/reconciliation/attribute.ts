import { retrieveIntent } from "../intents/retrieve"

import type { UnmatchedCharge } from "./compare"

import type { NewDiscrepancy } from "@checkout-studio/database"

/**
 * Whose payment a charge with no order of ours was.
 *
 * The question `compare` deliberately does not answer. A succeeded charge
 * with a payment intent and no order is either the case the whole
 * architecture exists to prevent — docs/stripe-integration.md §
 * Reconciliation: "a customer paid and we have no record" — or a payment the
 * merchant took through their own integration, on an account that is theirs
 * to use for anything.
 *
 * The intent's metadata is what tells them apart. `intents/create.ts` writes
 * `pageId` on every intent we open, so an intent carrying one was opened by a
 * checkout of ours and an intent carrying none was not.
 *
 * ## One call per unmatched charge
 *
 * In a healthy account that is no calls at all, because every charge matched
 * an order. The cost is therefore proportional to how wrong things are, which
 * is the right shape for it — but only up to a point, which is why there is a
 * ceiling below.
 *
 * ## An outage is not handled here
 *
 * `stripeCall` throws on a 5xx, a timeout and a refused connection, and only
 * returns a refusal for a 4xx or a 200 that cannot be read. So Stripe being
 * down leaves this function as an exception for the caller to record a failed
 * run from, exactly as it already does for anything else that throws mid-run,
 * and `unreadable` is about the narrower case: Stripe answered, and what it
 * said was not an answer.
 */

/**
 * How many charges one window will ask Stripe about.
 *
 * A merchant may connect an account they already use heavily for their own
 * business and take only a few sales a week through a checkout of ours. Every
 * one of their own charges is unmatched, every hour, forever, and attributing
 * each one individually would spend real money asking Stripe to confirm what
 * it confirmed an hour ago.
 *
 * Past the ceiling the run is recorded as failed rather than attributed. That
 * is a consequence worth stating plainly: such an account is never
 * reconciled, and its report says so every hour until somebody looks. An
 * account with two hundred unmatched charges in one hour is either in serious
 * trouble or not really being used for Checkout Studio, and both of those
 * want a human rather than another two hundred API calls.
 */
const ATTRIBUTION_LIMIT = 200

/**
 * The orphans among a window's unmatched charges, and whether that is all of
 * them.
 *
 * `unreadable` carries the reason the caller records as `lastError`, which
 * makes the run `failed`. Orphans found before the stop are kept and
 * reported: `reconciliationRepository.record` takes discrepancies alongside a
 * reason deliberately, because getting part way and then losing the
 * connection is ordinary, and a charge already established as ours and
 * unrecorded does not become less true because the next one could not be
 * read.
 */
export interface Attribution {
  /** Charges that were ours, paid, and never recorded. */
  orphans: NewDiscrepancy[]
  /** Why the attribution stopped early. Null when every charge was asked about. */
  unreadable: string | null
}

export async function attributeCharges(
  charges: readonly UnmatchedCharge[],
  account: string,
  secretKey: string,
): Promise<Attribution> {
  const orphans: NewDiscrepancy[] = []

  if (charges.length > ATTRIBUTION_LIMIT) {
    return {
      orphans,
      unreadable: `${String(charges.length)} charges on this account have no order of ours, which is more than one window will ask Stripe to account for.`,
    }
  }

  for (const charge of charges) {
    const intent = await retrieveIntent(charge.paymentIntentId, account, secretKey)

    /*
     * Stopping rather than carrying on, because of what a refusal here can
     * actually be. A 403 means the connection was revoked and a 429 means we
     * are being rate limited; both apply to every remaining charge, and in
     * the second case two hundred more calls are not merely wasted but the
     * very thing being complained about. A 404 on an intent a charge named is
     * the one isolated case, and it is isolated and permanent — carrying on
     * would lengthen the list without changing the run's outcome, since one
     * unattributed charge fails it either way.
     *
     * So the account is left unreconciled and says so every hour, which is
     * the same bargain the ceiling above makes: a report that admits what it
     * does not know, until somebody looks at it.
     */
    if (!intent.ok) {
      return {
        orphans,
        unreadable: `Stripe would not say whose payment ${charge.paymentIntentId} was. ${intent.message}`,
      }
    }

    /*
     * No page of ours on the intent means no checkout of ours opened it. The
     * merchant's own payment, on their own account, and none of our business.
     */
    const pageId = intent.value.metadata["pageId"]

    if (pageId === undefined || pageId === "") continue

    orphans.push({
      kind: "orphan_charge",
      stripeChargeId: charge.id,
      stripeAmount: charge.amount,
      currency: charge.currency,
    })
  }

  return { orphans, unreadable: null }
}
