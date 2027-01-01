import { reconcileAccount } from "./account"

import type { ReconciledAccount } from "./account"

import { reconciliationRepository } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

/**
 * One turn of the hourly job, across accounts.
 *
 * docs/stripe-integration.md § Reconciliation opens with "Hourly job / For
 * each connected account". `reconcileAccount` is the inner loop's body; this
 * is the loop, and the only things it decides are which accounts and over what
 * period.
 *
 * ## The window is the hour that has closed, held back a little
 *
 * Not the hour up to this moment. A charge taken thirty seconds ago whose
 * delivery is still in Stripe's own queue would be compared before anything
 * could possibly have recorded it — every run would report its last few
 * seconds of takings as suspicious. `SETTLING_MINUTES` is how long a window
 * waits before anyone asks about it.
 *
 * It does not need to be long. A delivery that has not arrived within a few
 * minutes is one the retry schedule is already working on, and
 * `findArrivingPayments` answers for that case however late it is. The hold is
 * only for the gap between a charge existing and anything at all knowing about
 * it.
 *
 * ## Consecutive windows tile
 *
 * `start` is `end` minus an hour, and `end` moves with the clock, so two runs
 * an hour apart cover two adjacent hours. Runs closer together overlap, which
 * is safe rather than free: a discrepancy inside the overlap is recorded by
 * both, and the report says elsewhere that two runs observing the same thing
 * made two observations rather than a conflict.
 *
 * What the job does not yet do is cover a window it missed. An account that
 * was not reached, or was reached and failed, is put at the front of the queue
 * next time — but over the new hour, not the one it lost. Catching up means a
 * window derived per account from its last successful run, with a ceiling so a
 * dormant account does not ask for a month of charges at once, and that is its
 * own piece of work.
 */

/** One hour, as the spec asks for. */
const WINDOW_MINUTES = 60

/**
 * How long a window settles before it is reconciled.
 *
 * Long enough for Stripe to have delivered and for a handler to have written
 * an order, which is ordinarily a second or two.
 */
const SETTLING_MINUTES = 5

/**
 * How many accounts one invocation will get through.
 *
 * Each costs a charge listing, a database read, and up to the attribution
 * ceiling in further calls, so this is a time budget as much as a count: it is
 * set below what the route's `maxDuration` allows, so that a run ends because
 * it is finished rather than because it was killed halfway with some accounts
 * silently unreconciled.
 */
const ACCOUNTS_PER_RUN = 25

export interface SweepRun {
  /** The platform key. Every listing is read on the merchant's account. */
  secretKey: string
  /** The moment the job fired. The window is measured back from it. */
  now: Date
}

export interface SweepSummary {
  /** The window every account in this run was reconciled over. */
  windowStart: Date
  windowEnd: Date
  accounts: number
  /** Active accounts this run did not reach. Persistently above zero is a bug. */
  skipped: number
  discrepancies: number
  orphans: number
  /** Accounts whose run could not be completed. */
  failed: number
}

function windowFor(now: Date): { start: Date; end: Date } {
  const end = new Date(now.getTime() - SETTLING_MINUTES * 60 * 1_000)

  return { start: new Date(end.getTime() - WINDOW_MINUTES * 60 * 1_000), end }
}

export async function sweepAccounts(run: SweepRun): Promise<SweepSummary> {
  const window = windowFor(run.now)

  const [accounts, total] = await Promise.all([
    reconciliationRepository.accountsToReconcile(ACCOUNTS_PER_RUN),
    reconciliationRepository.countAccountsToReconcile(),
  ])

  const results: ReconciledAccount[] = []

  /*
   * One at a time, not in parallel. Every account's turn spends Stripe's rate
   * limit on the platform key, and a run that fires twenty-five listings and a
   * few hundred intent retrievals at once would be throttled into failing runs
   * for accounts that were perfectly fine. The budget above is what keeps the
   * sequence short enough to finish.
   */
  for (const stripeAccountId of accounts) {
    results.push(
      await reconcileAccount({
        stripeAccountId,
        window,
        secretKey: run.secretKey,
        startedAt: new Date(),
      }),
    )
  }

  const summary: SweepSummary = {
    windowStart: window.start,
    windowEnd: window.end,
    accounts: results.length,
    skipped: Math.max(total - results.length, 0),
    discrepancies: results.reduce((count, result) => count + result.discrepancies, 0),
    orphans: results.reduce((count, result) => count + result.orphans, 0),
    failed: results.filter((result) => result.lastError !== null).length,
  }

  logger[summary.failed > 0 || summary.skipped > 0 ? "warn" : "info"]("reconciliation.sweep", {
    ...summary,
    windowStart: window.start.toISOString(),
    windowEnd: window.end.toISOString(),
  })

  return summary
}
