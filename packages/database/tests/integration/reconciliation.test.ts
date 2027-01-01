import { beforeEach, describe, expect, it } from "vitest"

import { reconciliationRepository } from "../../src"
import type { FinishedRun, NewDiscrepancy } from "../../src"
import { projectRepository } from "../../src/repositories/project"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * What reconciliation found, written down.
 *
 * The comparison that produces these is its own piece of work. What is
 * tested here is the record: that a run which found nothing still leaves a
 * row, that the outcome is derived from what happened rather than asserted
 * by the caller, and that a report is never half written.
 */

const STARTED = new Date("2026-06-15T12:00:00.000Z")
const FINISHED = new Date("2026-06-15T12:00:04.000Z")
const WINDOW_START = new Date("2026-06-15T11:00:00.000Z")
const WINDOW_END = new Date("2026-06-15T12:00:00.000Z")

function orphan(overrides: Partial<NewDiscrepancy> = {}): NewDiscrepancy {
  return {
    kind: "orphan_charge",
    stripeChargeId: "ch_1",
    stripeAmount: 10_000,
    currency: "usd",
    ...overrides,
  }
}

function run(overrides: Partial<FinishedRun> = {}): FinishedRun {
  return {
    stripeAccountId: "acct_merchant",
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    // Deliberately unequal. Equal counts would make a report that swapped
    // them look right, and in a clean window they usually are equal.
    chargesChecked: 12,
    ordersChecked: 11,
    startedAt: STARTED,
    finishedAt: FINISHED,
    discrepancies: [],
    ...overrides,
  }
}

function stored(id: string) {
  return prisma.reconciliationRun.findUnique({
    where: { id },
    include: { discrepancies: true },
  })
}

beforeEach(truncateAll)

describe("recording a run", () => {
  it("leaves a row for a run that found nothing", async () => {
    /*
     * The whole reason a clean run is written. Without it, "no
     * discrepancies" and "the job never ran" look identical, and an
     * environment where nothing is checked looks exactly like one where
     * everything is fine.
     */
    const id = await reconciliationRepository.record(run())

    expect(await stored(id)).toMatchObject({
      stripeAccountId: "acct_merchant",
      outcome: "clean",
      chargesChecked: 12,
      ordersChecked: 11,
      lastError: null,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    })
  })

  it("records when the work happened, not when the row was written", async () => {
    // The row is written once, at the end, so both are passed. A default of
    // now() would record the write and call it the run.
    const id = await reconciliationRepository.record(run())

    expect(await stored(id)).toMatchObject({ startedAt: STARTED, finishedAt: FINISHED })
  })

  it("calls a run with something in it discrepant", async () => {
    const id = await reconciliationRepository.record(run({ discrepancies: [orphan()] }))

    expect((await stored(id))?.outcome).toBe("discrepant")
  })

  it("calls a run that could not finish failed", async () => {
    // An account whose charges could not be read is not the same as one
    // nobody looked at.
    const id = await reconciliationRepository.record(
      run({ chargesChecked: 0, ordersChecked: 0, lastError: "stripe was unreachable" }),
    )

    expect(await stored(id)).toMatchObject({
      outcome: "failed",
      lastError: "stripe was unreachable",
    })
  })

  it("reports a run that failed after finding something as failed", async () => {
    /*
     * Not a contradiction worth refusing: a run can get part way, find
     * something, and then lose the connection. Both are kept, and `failed`
     * is the more important of the two to report.
     */
    const id = await reconciliationRepository.record(
      run({ lastError: "the connection dropped", discrepancies: [orphan()] }),
    )

    const row = await stored(id)

    expect(row?.outcome).toBe("failed")
    expect(row?.discrepancies).toHaveLength(1)
  })

  it("keeps a note of a failure rather than a transcript of it", async () => {
    const id = await reconciliationRepository.record(run({ lastError: "x".repeat(2000) }))

    expect((await stored(id))?.lastError).toHaveLength(500)
  })

  it("stores a charge we have no order for", async () => {
    const id = await reconciliationRepository.record(run({ discrepancies: [orphan()] }))

    expect((await stored(id))?.discrepancies[0]).toMatchObject({
      kind: "orphan_charge",
      stripeChargeId: "ch_1",
      stripeAmount: 10_000,
      currency: "usd",
      // No order of ours, so nothing is invented for it.
      orderId: null,
      recordedAmount: null,
    })
  })

  it("stores an order Stripe has no charge for", async () => {
    const id = await reconciliationRepository.record(
      run({
        discrepancies: [
          {
            kind: "phantom_order",
            orderId: "ord_1",
            recordedAmount: 2_500,
            currency: "eur",
          },
        ],
      }),
    )

    expect((await stored(id))?.discrepancies[0]).toMatchObject({
      kind: "phantom_order",
      orderId: "ord_1",
      recordedAmount: 2_500,
      currency: "eur",
      stripeChargeId: null,
      stripeAmount: null,
    })
  })

  it("stores both sides of a disagreement about the total", async () => {
    const id = await reconciliationRepository.record(
      run({
        discrepancies: [
          {
            kind: "amount_mismatch",
            stripeChargeId: "ch_1",
            orderId: "ord_1",
            stripeAmount: 10_000,
            recordedAmount: 9_000,
            currency: "usd",
          },
        ],
      }),
    )

    expect((await stored(id))?.discrepancies[0]).toMatchObject({
      stripeAmount: 10_000,
      recordedAmount: 9_000,
    })
  })

  it("stores every discrepancy a run found", async () => {
    const id = await reconciliationRepository.record(
      run({
        discrepancies: [
          orphan({ stripeChargeId: "ch_1" }),
          orphan({ stripeChargeId: "ch_2" }),
          { kind: "refund_missing", stripeChargeId: "ch_3", orderId: "ord_3", currency: "gbp" },
        ],
      }),
    )

    const row = await stored(id)

    expect(row?.discrepancies).toHaveLength(3)
    expect(row?.discrepancies.map((found) => found.kind).sort()).toStrictEqual([
      "orphan_charge",
      "orphan_charge",
      "refund_missing",
    ])
  })

  it("writes the run and what it found together", async () => {
    /*
     * One write. A reader counting orphan charges under a run that claims to
     * be clean would be worse than no report at all, so there is no moment
     * where the row exists without them.
     */
    const id = await reconciliationRepository.record(run({ discrepancies: [orphan()] }))

    const [onlyRun] = await prisma.reconciliationRun.findMany()

    expect(onlyRun?.id).toBe(id)
    expect(await prisma.reconciliationDiscrepancy.count({ where: { runId: id } })).toBe(1)
  })

  it("keeps each account's run separate", async () => {
    await reconciliationRepository.record(run())
    await reconciliationRepository.record(run({ stripeAccountId: "acct_other" }))

    expect(
      await prisma.reconciliationRun.count({ where: { stripeAccountId: "acct_merchant" } }),
    ).toBe(1)
    expect(await prisma.reconciliationRun.count({ where: { stripeAccountId: "acct_other" } })).toBe(
      1,
    )
  })

  it("lets the same window be checked twice", async () => {
    // Re-running a window is harmless and sometimes right: the report is a
    // record of what was observed, and two runs observing the same thing is
    // two observations rather than a conflict.
    await reconciliationRepository.record(run({ discrepancies: [orphan()] }))
    await reconciliationRepository.record(run({ discrepancies: [orphan()] }))

    expect(await prisma.reconciliationRun.count()).toBe(2)
    expect(await prisma.reconciliationDiscrepancy.count()).toBe(2)
  })

  it("takes its findings away with it", async () => {
    // A discrepancy without the run that found it is not a record of
    // anything, which is the one relation here that cascades.
    const id = await reconciliationRepository.record(run({ discrepancies: [orphan()] }))

    await prisma.reconciliationRun.delete({ where: { id } })

    expect(await prisma.reconciliationDiscrepancy.count()).toBe(0)
  })
})

/**
 * The kind the spec's four do not cover.
 *
 * An enum value the database will not accept is a kind the comparison can
 * name and the report cannot hold, which would turn a divergence into a
 * failed write — the quietest way possible to lose the thing being reported.
 */
describe("a refund we hold and Stripe does not", () => {
  it("is a kind the report can store", async () => {
    const id = await reconciliationRepository.record(
      run({
        discrepancies: [
          {
            kind: "refund_overstated",
            stripeChargeId: "ch_reversed",
            orderId: "ord_1",
            stripeAmount: 0,
            recordedAmount: 4_000,
            currency: "gbp",
          },
        ],
      }),
    )

    expect((await stored(id))?.discrepancies).toMatchObject([
      {
        kind: "refund_overstated",
        stripeChargeId: "ch_reversed",
        orderId: "ord_1",
        stripeAmount: 0,
        recordedAmount: 4_000,
        currency: "gbp",
      },
    ])
  })

  it("makes the run discrepant, as any other finding does", async () => {
    const id = await reconciliationRepository.record(
      run({ discrepancies: [{ kind: "refund_overstated", currency: "gbp" }] }),
    )

    expect((await stored(id))?.outcome).toBe("discrepant")
  })
})

/**
 * Whose turn it is to be reconciled.
 *
 * The question a scheduled run starts from, and the one place the job decides
 * who gets checked. Two things have to hold: every active account is eligible
 * whether or not we hold any record of activity on it — the account whose
 * every delivery failed is exactly the one to catch — and a limit that bites
 * must not always bite the same merchants.
 */
describe("the accounts a run should check", () => {
  let accounts = 0

  /** A connected account, on its own project. */
  async function connected(
    stripeAccountId: string,
    status: "active" | "revoked" = "active",
  ): Promise<string> {
    accounts += 1
    const tenant = await createTenant()
    const project = await projectRepository.create(tenant, {
      name: "P",
      slug: `recon-${String(Date.now())}-${String(accounts)}`,
    })

    await prisma.stripeConnection.create({
      data: { projectId: project.id, stripeAccountId, status },
    })

    return project.id
  }

  /** A run that reached the end of a window for one account. */
  async function checkedAt(stripeAccountId: string, windowEnd: Date): Promise<void> {
    await reconciliationRepository.record(
      run({ stripeAccountId, windowEnd, windowStart: new Date(windowEnd.getTime() - 3_600_000) }),
    )
  }

  it("names an account nobody has reconciled", async () => {
    await connected("acct_new")

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual(["acct_new"])
  })

  /*
   * The spec says "with activity in the window", and read literally that is a
   * trap: our only measure of activity is orders, and an account whose every
   * delivery failed has none. Filtering on our own records would blind the job
   * to the case it exists for.
   */
  it("names an account we hold nothing at all for", async () => {
    await connected("acct_quiet")

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual(["acct_quiet"])
  })

  it("leaves out a revoked connection", async () => {
    await connected("acct_gone", "revoked")

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([])
  })

  /*
   * `stripeAccountId` is not unique in StripeConnection: one account can serve
   * several projects. Reconciling per connection would compare the same
   * charges twice and report every discrepancy as many times over.
   */
  it("names an account once however many projects it serves", async () => {
    await connected("acct_shared")
    await connected("acct_shared")
    await connected("acct_shared")

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual(["acct_shared"])
  })

  it("puts the one checked longest ago first", async () => {
    await connected("acct_recent")
    await connected("acct_stale")

    await checkedAt("acct_recent", new Date("2026-06-15T12:00:00.000Z"))
    await checkedAt("acct_stale", new Date("2026-06-15T06:00:00.000Z"))

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([
      "acct_stale",
      "acct_recent",
    ])
  })

  /*
   * Ahead of everyone, because there is no evidence it has ever been checked.
   */
  it("puts an account nobody has checked ahead of one that has been", async () => {
    await connected("acct_checked")
    await connected("acct_never")

    await checkedAt("acct_checked", new Date("2026-06-15T06:00:00.000Z"))

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([
      "acct_never",
      "acct_checked",
    ])
  })

  /*
   * A failed run is a record that the account was *not* checked. Counting it
   * as progress would push a permanently unreadable account to the back of the
   * queue, which is the opposite of what its failures should do.
   */
  it("does not count a failed run as having checked the account", async () => {
    await connected("acct_failing")
    await connected("acct_fine")

    await checkedAt("acct_fine", new Date("2026-06-15T06:00:00.000Z"))
    await reconciliationRepository.record(
      run({
        stripeAccountId: "acct_failing",
        windowEnd: new Date("2026-06-15T12:00:00.000Z"),
        lastError: "Stripe would not answer",
      }),
    )

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([
      "acct_failing",
      "acct_fine",
    ])
  })

  it("goes by the most recent successful run, not the first", async () => {
    await connected("acct_busy")
    await connected("acct_idle")

    await checkedAt("acct_busy", new Date("2026-06-15T06:00:00.000Z"))
    await checkedAt("acct_busy", new Date("2026-06-15T12:00:00.000Z"))
    await checkedAt("acct_idle", new Date("2026-06-15T09:00:00.000Z"))

    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([
      "acct_idle",
      "acct_busy",
    ])
  })

  it("hands back no more than it was asked for", async () => {
    await connected("acct_one")
    await connected("acct_two")
    await connected("acct_three")

    expect(await reconciliationRepository.accountsToReconcile(2)).toHaveLength(2)
  })

  /*
   * With the oldest first, a limit that bites costs every account a little
   * delay rather than starving the unlucky ones completely: the ones it
   * skipped this time are at the front next time.
   */
  it("gives the skipped accounts the front of the queue next time", async () => {
    await connected("acct_a")
    await connected("acct_b")
    await connected("acct_c")

    const first = await reconciliationRepository.accountsToReconcile(2)

    for (const stripeAccountId of first) {
      await checkedAt(stripeAccountId, new Date("2026-06-15T12:00:00.000Z"))
    }

    const second = await reconciliationRepository.accountsToReconcile(2)

    expect(second[0]).not.toBeUndefined()
    expect(first).not.toContain(second[0])
  })

  it("names nothing when no account is connected", async () => {
    expect(await reconciliationRepository.accountsToReconcile(10)).toStrictEqual([])
  })
})

describe("how many accounts there are to get through", () => {
  let counted = 0

  async function connected(
    stripeAccountId: string,
    status: "active" | "revoked" = "active",
  ): Promise<void> {
    counted += 1
    const tenant = await createTenant()
    const project = await projectRepository.create(tenant, {
      name: "P",
      slug: `count-${String(Date.now())}-${String(counted)}`,
    })

    await prisma.stripeConnection.create({
      data: { projectId: project.id, stripeAccountId, status },
    })
  }

  it("counts each active account once", async () => {
    await connected("acct_one")
    await connected("acct_two")

    expect(await reconciliationRepository.countAccountsToReconcile()).toBe(2)
  })

  it("counts an account serving several projects once", async () => {
    await connected("acct_shared")
    await connected("acct_shared")

    expect(await reconciliationRepository.countAccountsToReconcile()).toBe(1)
  })

  it("does not count a revoked connection", async () => {
    await connected("acct_live")
    await connected("acct_gone", "revoked")

    expect(await reconciliationRepository.countAccountsToReconcile()).toBe(1)
  })

  it("is nothing when no account is connected", async () => {
    expect(await reconciliationRepository.countAccountsToReconcile()).toBe(0)
  })
})
