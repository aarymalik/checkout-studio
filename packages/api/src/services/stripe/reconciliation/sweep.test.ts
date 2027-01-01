import { beforeEach, describe, expect, it, vi } from "vitest"

import type * as ObservabilityModule from "@checkout-studio/observability"

/**
 * One turn of the hourly job.
 *
 * `reconcileAccount` is tested where it lives, so what is left here is the
 * loop: which accounts, over what window, in what order, and what a run says
 * about the ones it did not reach.
 */

const NOW = new Date("2026-06-15T12:07:00.000Z")
const KEY = "sk_test_platform"

const { accountsToReconcile, countAccountsToReconcile, reconcileAccount, info, warn } = vi.hoisted(
  () => ({
    accountsToReconcile: vi.fn(),
    countAccountsToReconcile: vi.fn(),
    reconcileAccount: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
)

vi.mock("@checkout-studio/database", () => ({
  reconciliationRepository: { accountsToReconcile, countAccountsToReconcile },
}))

vi.mock("./account", () => ({ reconcileAccount }))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info, warn } }
})

const { sweepAccounts } = await import("./sweep")

function reconciled(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: "run_1",
    chargesChecked: 3,
    ordersChecked: 3,
    arriving: 0,
    discrepancies: 0,
    orphans: 0,
    lastError: null,
    ...overrides,
  }
}

beforeEach(() => {
  accountsToReconcile.mockReset()
  countAccountsToReconcile.mockReset()
  reconcileAccount.mockReset()
  info.mockReset()
  warn.mockReset()

  accountsToReconcile.mockResolvedValue(["acct_one"])
  countAccountsToReconcile.mockResolvedValue(1)
  reconcileAccount.mockResolvedValue(reconciled())
})

describe("the window a sweep covers", () => {
  /*
   * Held back five minutes. A charge taken thirty seconds ago whose delivery
   * is still in Stripe's queue would otherwise be compared before anything
   * could have recorded it, and every run would report its last few seconds of
   * takings as suspicious.
   */
  it("ends five minutes before the moment the job fired", async () => {
    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(summary.windowEnd).toStrictEqual(new Date("2026-06-15T12:02:00.000Z"))
  })

  it("is one hour long", async () => {
    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(summary.windowStart).toStrictEqual(new Date("2026-06-15T11:02:00.000Z"))
  })

  /*
   * Two runs an hour apart must cover two adjacent hours, with no gap between
   * them. A gap is a window nobody ever reconciles.
   */
  it("tiles with the window an hour later", async () => {
    const first = await sweepAccounts({ secretKey: KEY, now: NOW })
    const second = await sweepAccounts({
      secretKey: KEY,
      now: new Date(NOW.getTime() + 60 * 60 * 1_000),
    })

    expect(second.windowStart).toStrictEqual(first.windowEnd)
  })

  it("gives every account in the run the same window", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(2)

    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    for (const call of reconcileAccount.mock.calls) {
      const [asked] = call as [{ window: { start: Date; end: Date } }]

      expect(asked.window.start).toStrictEqual(summary.windowStart)
      expect(asked.window.end).toStrictEqual(summary.windowEnd)
    }
  })
})

describe("the accounts a sweep reaches", () => {
  it("reconciles each one the repository named", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two", "acct_three"])
    countAccountsToReconcile.mockResolvedValue(3)

    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(
      reconcileAccount.mock.calls.map(
        (call) => (call as [{ stripeAccountId: string }])[0].stripeAccountId,
      ),
    ).toStrictEqual(["acct_one", "acct_two", "acct_three"])
    expect(summary.accounts).toBe(3)
  })

  it("asks for no more than one run's allowance", async () => {
    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(accountsToReconcile).toHaveBeenCalledWith(25)
  })

  /*
   * The only sign that the allowance, or how often the job runs, is too small.
   * Without it an installation reconciling a third of its merchants looks
   * exactly like one reconciling all of them.
   */
  it("says how many it did not reach", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(40)

    expect((await sweepAccounts({ secretKey: KEY, now: NOW })).skipped).toBe(38)
  })

  it("says nothing was skipped when it got through them all", async () => {
    expect((await sweepAccounts({ secretKey: KEY, now: NOW })).skipped).toBe(0)
  })

  /*
   * An account disconnected between the count and the list would otherwise
   * give a negative figure, which reads as a surplus of reconciled accounts.
   */
  it("never reports a negative leftover", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(1)

    expect((await sweepAccounts({ secretKey: KEY, now: NOW })).skipped).toBe(0)
  })

  it("does nothing, and says so, when no account is connected", async () => {
    accountsToReconcile.mockResolvedValue([])
    countAccountsToReconcile.mockResolvedValue(0)

    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(reconcileAccount).not.toHaveBeenCalled()
    expect(summary).toMatchObject({ accounts: 0, skipped: 0, discrepancies: 0, failed: 0 })
  })

  /*
   * One at a time. Every turn spends the platform key's rate limit, and
   * twenty-five listings plus a few hundred intent retrievals fired at once
   * would be throttled into failing runs for accounts that were fine.
   */
  it("works one account at a time", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(2)

    let open = 0
    let most = 0

    reconcileAccount.mockImplementation(async () => {
      open += 1
      most = Math.max(most, open)
      await Promise.resolve()
      open -= 1

      return reconciled()
    })

    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(most).toBe(1)
  })

  it("passes the platform key each account is read with", async () => {
    await sweepAccounts({ secretKey: KEY, now: NOW })

    const [asked] = reconcileAccount.mock.calls[0] as [{ secretKey: string }]

    expect(asked.secretKey).toBe(KEY)
  })
})

describe("what a sweep adds up", () => {
  it("totals the findings across accounts", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(2)
    reconcileAccount
      .mockResolvedValueOnce(reconciled({ discrepancies: 2, orphans: 1 }))
      .mockResolvedValueOnce(reconciled({ discrepancies: 3, orphans: 2 }))

    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(summary.discrepancies).toBe(5)
    expect(summary.orphans).toBe(3)
  })

  it("counts the accounts that could not be checked", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two"])
    countAccountsToReconcile.mockResolvedValue(2)
    reconcileAccount
      .mockResolvedValueOnce(reconciled({ lastError: "Stripe would not answer" }))
      .mockResolvedValueOnce(reconciled())

    const summary = await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(summary.failed).toBe(1)
    expect(summary.accounts).toBe(2)
  })

  /*
   * One account failing is not a reason to stop: the others are independent,
   * and abandoning them would turn one unreadable merchant into an hour in
   * which nobody was checked.
   */
  it("carries on past an account that could not be checked", async () => {
    accountsToReconcile.mockResolvedValue(["acct_one", "acct_two", "acct_three"])
    countAccountsToReconcile.mockResolvedValue(3)
    reconcileAccount.mockResolvedValueOnce(reconciled({ lastError: "no" }))

    expect((await sweepAccounts({ secretKey: KEY, now: NOW })).accounts).toBe(3)
  })
})

describe("the line a sweep leaves behind", () => {
  it("is written at info when every account was reached and checked", async () => {
    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(info).toHaveBeenCalledWith("reconciliation.sweep", expect.anything())
    expect(warn).not.toHaveBeenCalled()
  })

  it("is written at warn when an account could not be checked", async () => {
    reconcileAccount.mockResolvedValue(reconciled({ lastError: "Stripe would not answer" }))

    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(warn).toHaveBeenCalledWith(
      "reconciliation.sweep",
      expect.objectContaining({ failed: 1 }),
    )
  })

  it("is written at warn when accounts were left unreached", async () => {
    countAccountsToReconcile.mockResolvedValue(50)

    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(warn).toHaveBeenCalledWith(
      "reconciliation.sweep",
      expect.objectContaining({ skipped: 49 }),
    )
  })

  it("says how many charges were orphaned", async () => {
    reconcileAccount.mockResolvedValue(reconciled({ discrepancies: 1, orphans: 1 }))

    await sweepAccounts({ secretKey: KEY, now: NOW })

    expect(info).toHaveBeenCalledWith(
      "reconciliation.sweep",
      expect.objectContaining({ orphans: 1 }),
    )
  })
})
