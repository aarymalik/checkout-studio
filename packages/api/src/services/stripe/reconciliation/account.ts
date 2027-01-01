import { listCharges } from "../charges/list"
import { attributeCharges } from "./attribute"
import { compare } from "./compare"

import type { ListedCharge } from "../charges/list"

import {
  orderRepository,
  reconciliationRepository,
  webhookEventRepository,
} from "@checkout-studio/database"
import type { NewDiscrepancy, ReconciliationWindow } from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"

/**
 * One connected account, one window, one row in the report.
 *
 * docs/stripe-integration.md § Reconciliation: "For each connected account
 * with activity in the window". This is one account's turn — listing both
 * sides, comparing them, asking Stripe about what did not match, and writing
 * down what it found. A run always ends in a row, including when it could not
 * finish, because "nothing diverged" and "the job never ran" must never look
 * alike.
 *
 * ## The windows, and why only one of them is widened
 *
 * A charge's `created` is when the payment happened. An order's `createdAt`
 * is when the webhook handler wrote the row — normally a second or two later,
 * which is enough to put the two on opposite sides of an hour boundary. A
 * charge at 11:59:59 whose order landed at 12:00:01 would be a charge with no
 * order in one window and an order with no charge in the next: two critical
 * alerts about one payment that was recorded correctly.
 *
 * So the charge listing reaches back by `BOUNDARY_GRACE_MINUTES` while the
 * order listing stays exact. The extra charges are there to be matched
 * against, never to be reported on — see below.
 *
 * ## Why the grace is minutes and not days
 *
 * The first answer looks like it should be the retry schedule's reach, since
 * `webhookEvent.claimDue` will retry a delivery for `RETRY_WINDOW_HOURS` —
 * seventy-two hours — and an order written at the end of that is genuinely
 * three days behind its charge.
 *
 * It cannot be. `listCharges` reads at most `PAGE_SIZE * PAGE_LIMIT` charges,
 * so widening to seventy-two hours multiplies the charges read per run by
 * about seventy-two: an account taking more than roughly seventy charges an
 * hour would exceed the ceiling, be reported as truncated, and fail every
 * single run. The cure would reliably destroy reconciliation for exactly the
 * merchants who most need it.
 *
 * Minutes buy the common case for almost nothing — a prompt delivery that
 * straddled a boundary, and the first two retries at one and five minutes.
 * What they do not buy is an order written hours late by a delivery retried
 * for a long time, and no width can: seventy-two hours is where that ends and
 * seventy-two hours is unusable. The window is the wrong instrument for it.
 *
 * `findArrivingPayments` is the right one. A charge whose delivery is still
 * coming is not an orphan, whether it is four minutes late or forty hours, and
 * asking the retry worker's own state costs one query rather than seventy-two
 * times the page budget.
 *
 * ## A finding belongs to the run whose window holds the thing it is about
 *
 * Everything on the charge side is reported only for charges inside the exact
 * window. The grace region exists so that matches can be found in it, and for
 * two reasons it must not produce findings of its own.
 *
 * A duplicate alert is the smaller reason: a charge in the overlap was
 * already compared by the previous run, and reporting it again would raise
 * the same amount mismatch twice.
 *
 * The larger one is that the overlap would otherwise be charged against the
 * attribution ceiling. A merchant who uses their Stripe account for their own
 * business has every one of their own charges unmatched, forever, and asking
 * Stripe about the grace region's worth of them as well would spend the
 * budget on charges this run is not answering for.
 *
 * Orders need no such filter: their window is already the exact one.
 */

/**
 * How far back the charge listing reaches past the window it is reconciling.
 *
 * Long enough for a delivery that arrived promptly either side of a boundary,
 * and for the schedule's first two retries. Short enough that the charges
 * read per run grow by a quarter of an hour rather than by days.
 */
const BOUNDARY_GRACE_MINUTES = 15

export interface AccountRun {
  stripeAccountId: string
  /**
   * The period being reconciled, half-open.
   *
   * The order repository's type rather than a third one of our own: it is the
   * window `findForReconciliation` is given unchanged, and `ChargeWindow`
   * already says the same thing a layer away. Three identical shapes would
   * only invite one of them to drift.
   */
  window: ReconciliationWindow
  /** The platform key. Both listings are read on the merchant's account. */
  secretKey: string
  /** When the run began. Recorded with `finishedAt` as how long it took. */
  startedAt: Date
}

/** What one account's turn came to. */
export interface ReconciledAccount {
  runId: string
  /** Charges inside the exact window. The grace region is not counted. */
  chargesChecked: number
  ordersChecked: number
  /**
   * Charges with no order yet whose delivery is still coming.
   *
   * Not discrepancies, and reported because a clean run with fifty of these is
   * a different situation from a clean run with none: it says the retry worker
   * is behind, which nothing else in the report would show.
   */
  arriving: number
  discrepancies: number
  /**
   * How many of those were orphan charges.
   *
   * Separated from the rest because it is the one finding that means a
   * customer paid and we have no record of it, and the only one the spec sends
   * to on-call. A caller aggregating over accounts needs it without reading
   * the report back.
   */
  orphans: number
  /** Why the run could not be completed. Null when it was. */
  lastError: string | null
}

function startOfChargeWindow(window: ReconciliationWindow): Date {
  return new Date(window.start.getTime() - BOUNDARY_GRACE_MINUTES * 60 * 1_000)
}

export async function reconcileAccount(run: AccountRun): Promise<ReconciledAccount> {
  const { stripeAccountId, window } = run

  /*
   * A failure is a row, not a thrown exception. One account's charges being
   * unreadable is not grounds for recording nothing about it: a run that
   * threw and left nothing behind is indistinguishable from an account
   * nobody looked at, which is the one thing the report exists to rule out.
   *
   * So everything that talks to Stripe is inside this, and every way out
   * writes a run. What the database itself refusing to write leaves is an
   * exception, which is correct — there is nowhere left to record anything.
   */
  try {
    const listed = await listCharges(
      { start: startOfChargeWindow(window), end: window.end },
      stripeAccountId,
      run.secretKey,
    )

    if (!listed.ok) {
      return await failed(run, `Stripe would not list this account's charges. ${listed.message}`)
    }

    if (listed.value.truncated) {
      return await failed(
        run,
        "This account took more charges in the window than one run will read, so there is nothing here that can safely be compared.",
      )
    }

    const orders = await orderRepository.findForReconciliation(stripeAccountId, window)

    if (orders.truncated) {
      return await failed(
        run,
        "This account has more orders in the window than one run will read, so there is nothing here that can safely be compared.",
      )
    }

    const inWindow = (charge: ListedCharge): boolean => charge.createdAt >= window.start
    const comparison = compare(listed.value.charges, orders.orders)

    /*
     * The grace region's charges were matched against and are now dropped.
     * Only the ids are kept, because that is what a charge-side finding
     * names.
     */
    const reportable = new Set(listed.value.charges.filter(inWindow).map((charge) => charge.id))

    /*
     * The three-way split an unmatched charge actually has.
     *
     * A delivery still arriving means the order is on its way: ours, pending,
     * and not a discrepancy. No delivery at all leaves the question
     * `attributeCharges` answers — ours and lost, or the merchant's own.
     *
     * Asked before the attribution and not after, so that a payment whose
     * order is merely late does not spend one of the two hundred calls that
     * budget allows. On an account whose retry worker is behind, that is the
     * difference between asking about the few charges in question and
     * exhausting the budget on charges that are fine.
     *
     * The clock is the run's own rather than the window's end. The question is
     * whether a delivery is coming now, which a window reconciled after the
     * fact has nothing to say about.
     */
    const unmatchedInWindow = comparison.unmatchedCharges.filter(inWindow)

    const arriving = new Set(
      await webhookEventRepository.findArrivingPayments(
        unmatchedInWindow.map((charge) => charge.paymentIntentId),
        run.startedAt,
      ),
    )

    const attribution = await attributeCharges(
      unmatchedInWindow.filter((charge) => !arriving.has(charge.paymentIntentId)),
      stripeAccountId,
      run.secretKey,
    )

    const discrepancies: NewDiscrepancy[] = [
      ...comparison.discrepancies.filter(
        (found) => found.stripeChargeId === undefined || reportable.has(found.stripeChargeId),
      ),
      ...attribution.orphans,
    ]

    return await write(run, {
      chargesChecked: reportable.size,
      ordersChecked: orders.orders.length,
      arriving: arriving.size,
      discrepancies,
      lastError: attribution.unreadable,
    })
  } catch (error) {
    /*
     * Stripe being unreachable arrives here rather than as a refusal:
     * `stripeCall` throws on a 5xx, a timeout and a refused connection. The
     * account is recorded as unchecked and the next window tries again.
     */
    const message = error instanceof Error ? error.message : String(error)

    return await failed(run, `The run could not be completed. ${message}`)
  }
}

/** A run that compared nothing, with the reason it compared nothing. */
async function failed(run: AccountRun, reason: string): Promise<ReconciledAccount> {
  return write(run, {
    chargesChecked: 0,
    ordersChecked: 0,
    arriving: 0,
    discrepancies: [],
    lastError: reason,
  })
}

interface RunResult {
  chargesChecked: number
  ordersChecked: number
  arriving: number
  discrepancies: NewDiscrepancy[]
  lastError: string | null
}

/**
 * The one place a run is written, so that every path through the above
 * leaves exactly one row.
 *
 * `finishedAt` is taken here rather than passed, because it is the moment the
 * work stopped and this is where the work stops.
 */
async function write(run: AccountRun, result: RunResult): Promise<ReconciledAccount> {
  const runId = await reconciliationRepository.record({
    stripeAccountId: run.stripeAccountId,
    windowStart: run.window.start,
    windowEnd: run.window.end,
    chargesChecked: result.chargesChecked,
    ordersChecked: result.ordersChecked,
    ...(result.lastError === null ? {} : { lastError: result.lastError }),
    startedAt: run.startedAt,
    finishedAt: new Date(),
    discrepancies: result.discrepancies,
  })

  const orphans = result.discrepancies.filter((found) => found.kind === "orphan_charge").length

  logger[result.lastError !== null || orphans > 0 ? "error" : "info"]("reconciliation.account", {
    runId,
    stripeAccountId: run.stripeAccountId,
    windowStart: run.window.start.toISOString(),
    windowEnd: run.window.end.toISOString(),
    chargesChecked: result.chargesChecked,
    ordersChecked: result.ordersChecked,
    arriving: result.arriving,
    discrepancies: result.discrepancies.length,
    orphans,
    ...(result.lastError === null ? {} : { lastError: result.lastError }),
  })

  return {
    runId,
    chargesChecked: result.chargesChecked,
    ordersChecked: result.ordersChecked,
    arriving: result.arriving,
    discrepancies: result.discrepancies.length,
    orphans,
    lastError: result.lastError,
  }
}
