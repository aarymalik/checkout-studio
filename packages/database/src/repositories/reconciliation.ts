import "server-only"

import { prisma } from "../client"

/**
 * What reconciliation found, written down.
 *
 * docs/stripe-integration.md § Reconciliation: "Idempotency and verification
 * reduce the chance of divergence. Reconciliation guarantees we notice it."
 * Noticing is half of it. The spec also asks for the discrepancies to be
 * "written to a reconciliation report", because an orphan charge means a
 * customer paid and we have no record of it — which is a thing somebody has
 * to look up a week later, not find in a log that has rotated.
 *
 * ## A clean run is a record too
 *
 * The reason there is a row at all when nothing diverged. Without it, "no
 * discrepancies" and "the job never ran" look identical, and an environment
 * where nothing is checked looks exactly like one where everything is fine.
 * That is the failure the hourly job exists to rule out, so it must not be
 * the failure the report has.
 *
 * ## Not tenant-scoped
 *
 * Keyed on the connected account, because that is what Stripe's charges are
 * keyed on and the spec reconciles "for each connected account". One account
 * can serve several projects, so a project is not the unit; and the caller
 * is a scheduled job with no tenant, like the webhook handlers.
 */

/** How a run for one account came out. Mirrors the schema's enum. */
export type ReconciliationOutcome = "clean" | "discrepant" | "failed"

/** What diverged. Mirrors the schema's enum. */
export type DiscrepancyKind =
  /** Stripe has a succeeded charge and we have no order for it. */
  | "orphan_charge"
  /** We have an order and Stripe has no charge behind it. */
  | "phantom_order"
  /** Both exist and the totals disagree. */
  | "amount_mismatch"
  /** Stripe shows a refund the order does not reflect. */
  | "refund_missing"
  /**
   * The order claims a refund Stripe does not show.
   *
   * The spec's four kinds assume a refunded total only grows. Stripe's can
   * fall — a refund that fails after being issued, or one reversed when a
   * dispute is resolved — and ours is set from whatever the last delivery
   * said, so the order can claim more went back than did. Not
   * `refund_missing`, which is the opposite, and not `amount_mismatch`,
   * whose figures are a total and a charge.
   */
  | "refund_overstated"

/**
 * One thing that did not line up.
 *
 * Which fields are present follows from the kind: an orphan charge has no
 * order of ours and a phantom order has no charge, so neither id is required
 * and neither amount is either. `currency` always is — every one of these is
 * about money, and a nullable column that is never null is a lie about the
 * data.
 */
export interface NewDiscrepancy {
  kind: DiscrepancyKind
  stripeChargeId?: string
  orderId?: string
  /** What Stripe says, in minor units. */
  stripeAmount?: number
  /** What we say, in minor units. */
  recordedAmount?: number
  currency: string
}

/**
 * A finished run, with whatever it found.
 *
 * `startedAt` and `finishedAt` are both passed because the row is written
 * once, at the end: the pair is how long the account took, and a default of
 * `now()` would quietly record the write instead of the work.
 */
export interface FinishedRun {
  stripeAccountId: string
  windowStart: Date
  windowEnd: Date
  chargesChecked: number
  ordersChecked: number
  /** Why it could not finish. Only for a run that failed. */
  lastError?: string
  startedAt: Date
  finishedAt: Date
  discrepancies: readonly NewDiscrepancy[]
}

/**
 * How much of a failure is kept, as on `WebhookEvent.lastError`.
 *
 * A note for whoever is reading the row, not something anything branches on.
 */
const REASON_LIMIT = 500

export const reconciliationRepository = {
  /**
   * Records a finished run and everything it found, as one write.
   *
   * The outcome is derived here rather than passed, because it is a
   * restatement of the other two arguments and a caller that could disagree
   * with them would eventually disagree with them: a run with discrepancies
   * is `discrepant`, one that could not finish is `failed`, and one that
   * compared everything and found nothing is `clean`.
   *
   * A reason and discrepancies together is not a contradiction worth
   * refusing — a run can get part way, find something, and then lose the
   * connection — and `failed` is the more important of the two to report, so
   * it wins.
   *
   * One transaction, so a report is never half written. A reader counting
   * orphan charges under a run that claims to be clean would be worse than
   * no report at all.
   */
  /**
   * Which connected accounts are next to be reconciled, least recent first.
   *
   * ## Every active account, not only the busy ones
   *
   * docs/stripe-integration.md § Reconciliation says "for each connected
   * account with activity in the window", and read literally that is a trap.
   * Our only measure of activity is orders, and an account whose every
   * delivery failed has no orders and no activity by that measure — which is
   * exactly the account the job exists to catch. Filtering on our own records
   * would blind it to the case it is for.
   *
   * So the cost is one charge listing per active account per run, whether or
   * not anything happened. An empty window is a cheap answer; not asking is a
   * missing one.
   *
   * ## Revoked connections are left out
   *
   * A revoked connection cannot be read — Stripe refuses the key — so every
   * run against one would be a failed row saying the same thing forever. What
   * a merchant's history needs after a disconnection is
   * § Connect Disconnection's business, not an hourly job's.
   *
   * ## Distinct by account, not by connection
   *
   * `stripeAccountId` is not unique in `StripeConnection`: one account can
   * serve several projects. Reconciling per connection would compare the same
   * charges two or three times and report every discrepancy as many times
   * over.
   *
   * ## Least recently reconciled first
   *
   * The caller takes a limited number per run, so the order decides who waits.
   * Oldest first, with accounts nobody has ever reconciled ahead of everyone —
   * that way a cap that is too small slows every account down a little instead
   * of starving the unlucky ones completely.
   *
   * A failed run does not count as having been reconciled. It is a record that
   * the account was *not* checked, and treating it as progress would push a
   * permanently unreadable account to the back of the queue, which is the
   * opposite of what its repeated failures should do.
   */
  async accountsToReconcile(limit: number): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ stripeAccountId: string }[]>`
      SELECT connected."stripeAccountId"
      FROM "StripeConnection" AS connected
      LEFT JOIN "ReconciliationRun" AS checked
        ON checked."stripeAccountId" = connected."stripeAccountId"
        AND checked.outcome <> 'failed'
      WHERE connected.status = 'active'
      GROUP BY connected."stripeAccountId"
      ORDER BY MAX(checked."windowEnd") ASC NULLS FIRST
      LIMIT ${limit}
    `

    return rows.map((row) => row.stripeAccountId)
  },

  /**
   * How many active accounts there are to get through in all.
   *
   * Counted so a run can say what it did not reach. A leftover figure that is
   * persistently above zero is the only sign that the cap, or how often the
   * job runs, is wrong — without it an installation reconciling a third of its
   * merchants looks exactly like one reconciling all of them.
   */
  async countAccountsToReconcile(): Promise<number> {
    const rows = await prisma.stripeConnection.findMany({
      where: { status: "active" },
      select: { stripeAccountId: true },
      distinct: ["stripeAccountId"],
    })

    return rows.length
  },

  async record(run: FinishedRun): Promise<string> {
    const outcome: ReconciliationOutcome =
      run.lastError !== undefined ? "failed" : run.discrepancies.length > 0 ? "discrepant" : "clean"

    const created = await prisma.reconciliationRun.create({
      data: {
        stripeAccountId: run.stripeAccountId,
        windowStart: run.windowStart,
        windowEnd: run.windowEnd,
        outcome,
        chargesChecked: run.chargesChecked,
        ordersChecked: run.ordersChecked,
        ...(run.lastError === undefined ? {} : { lastError: run.lastError.slice(0, REASON_LIMIT) }),
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        discrepancies: {
          create: run.discrepancies.map((found) => ({
            kind: found.kind,
            currency: found.currency,
            ...(found.stripeChargeId === undefined ? {} : { stripeChargeId: found.stripeChargeId }),
            ...(found.orderId === undefined ? {} : { orderId: found.orderId }),
            ...(found.stripeAmount === undefined ? {} : { stripeAmount: found.stripeAmount }),
            ...(found.recordedAmount === undefined ? {} : { recordedAmount: found.recordedAmount }),
          })),
        },
      },
      select: { id: true },
    })

    return created.id
  },
}
