import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { FinishedRun, ReconcilableOrder } from "@checkout-studio/database"
import type * as ObservabilityModule from "@checkout-studio/observability"

/**
 * One connected account's turn.
 *
 * The listings, the comparison and the attribution are each tested where they
 * live. What is left here is the assembly: that every path leaves exactly one
 * row, that a listing which cannot be trusted is never compared, and that the
 * grace region at the start of the charge window is matched against without
 * being reported on.
 */

const STARTED = new Date("2026-06-15T12:00:05.000Z")

const WINDOW = {
  start: new Date("2026-06-15T11:00:00.000Z"),
  end: new Date("2026-06-15T12:00:00.000Z"),
}

const KEY = "sk_test_platform"
const ACCOUNT = "acct_merchant"

const { record, findForReconciliation, findArrivingPayments, info, error } = vi.hoisted(() => ({
  record: vi.fn(),
  findForReconciliation: vi.fn(),
  findArrivingPayments: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  reconciliationRepository: { record },
  orderRepository: { findForReconciliation },
  webhookEventRepository: { findArrivingPayments },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info, error } }
})

const { reconcileAccount } = await import("./account")

interface ChargeRow {
  id: string
  object: string
  payment_intent: string | null
  amount: number
  amount_refunded: number
  currency: string
  created: number
  status: string
}

/** 2026-06-15T11:30:00Z, computed rather than guessed. */
const MID_WINDOW = Math.floor(new Date("2026-06-15T11:30:00.000Z").getTime() / 1_000)

function chargeRow(overrides: Partial<ChargeRow> = {}): ChargeRow {
  return {
    id: "ch_1",
    object: "charge",
    payment_intent: "pi_1",
    amount: 10_000,
    amount_refunded: 0,
    currency: "gbp",
    created: MID_WINDOW,
    status: "succeeded",
    ...overrides,
  }
}

function order(overrides: Partial<ReconcilableOrder> = {}): ReconcilableOrder {
  return {
    id: "ord_1",
    stripePaymentIntentId: "pi_1",
    currency: "GBP",
    total: 10_000,
    amountRefunded: 0,
    ...overrides,
  }
}

const fetchMock = vi.fn()

/** Charges first, then an intent per later call. */
function stripeAnswers(charges: ChargeRow[], ...intents: Record<string, string>[]): void {
  let call = 0

  fetchMock.mockImplementation((url: string) => {
    const body = url.includes("/charges")
      ? { object: "list", data: charges, has_more: false }
      : {
          id: "pi_1",
          object: "payment_intent",
          status: "succeeded",
          amount_received: 10_000,
          currency: "gbp",
          metadata: intents[Math.min(call, intents.length - 1)] ?? {},
        }

    if (!url.includes("/charges")) call += 1

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  })
}

function recorded(): FinishedRun {
  return (record.mock.calls[0] as [FinishedRun])[0]
}

/** The kinds the one recorded run was given, in the order they were given. */
function recordedKinds(): string[] {
  return recorded().discrepancies.map((found) => found.kind)
}

function aRun(): Parameters<typeof reconcileAccount>[0] {
  return { stripeAccountId: ACCOUNT, window: WINDOW, secretKey: KEY, startedAt: STARTED }
}

beforeEach(() => {
  record.mockReset()
  findForReconciliation.mockReset()
  findArrivingPayments.mockReset()
  info.mockReset()
  error.mockReset()
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)

  record.mockResolvedValue("run_1")
  findForReconciliation.mockResolvedValue({ orders: [order()], truncated: false })
  findArrivingPayments.mockResolvedValue([])
  stripeAnswers([chargeRow()])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a window that reconciled", () => {
  it("records a run with nothing in it", async () => {
    const result = await reconcileAccount(aRun())

    expect(result).toStrictEqual({
      runId: "run_1",
      chargesChecked: 1,
      ordersChecked: 1,
      arriving: 0,
      discrepancies: 0,
      orphans: 0,
      lastError: null,
    })
  })

  it("records the account and the window it was asked about", async () => {
    await reconcileAccount(aRun())

    expect(recorded()).toMatchObject({
      stripeAccountId: ACCOUNT,
      windowStart: WINDOW.start,
      windowEnd: WINDOW.end,
      startedAt: STARTED,
      discrepancies: [],
    })
  })

  /*
   * The pair is how long the account took, so a run that began before the
   * work must not record the moment it was written as the moment it started.
   */
  it("keeps the moment it began and stamps the moment it ended", async () => {
    await reconcileAccount(aRun())

    const run = recorded()

    expect(run.startedAt).toBe(STARTED)
    expect(run.finishedAt.getTime()).toBeGreaterThanOrEqual(STARTED.getTime())
  })

  it("leaves no reason on a run that finished", async () => {
    await reconcileAccount(aRun())

    expect(recorded().lastError).toBeUndefined()
  })

  it("asks Stripe about nothing when every charge matched", async () => {
    await reconcileAccount(aRun())

    const urls = fetchMock.mock.calls.map((call) => (call as [string])[0])

    expect(urls.filter((url) => url.includes("payment_intents"))).toStrictEqual([])
  })
})

describe("the grace at the start of the charge window", () => {
  /** A quarter of an hour before the window opens. */
  const BEFORE = Math.floor(new Date("2026-06-15T10:50:00.000Z").getTime() / 1_000)

  it("asks Stripe for charges from before the window", async () => {
    await reconcileAccount(aRun())

    const [url] = fetchMock.mock.calls[0] as [string]
    const asked = new URL(url)
    const from = Number(asked.searchParams.get("created[gte]")) * 1_000

    expect(from).toBe(WINDOW.start.getTime() - 15 * 60 * 1_000)
    expect(Number(asked.searchParams.get("created[lt]")) * 1_000).toBe(WINDOW.end.getTime())
  })

  /*
   * The whole reason the grace exists. A charge seconds before the boundary
   * whose order landed seconds after it is one correctly recorded payment,
   * and without the overlap it would be an orphan charge in this window and
   * a phantom order in the last.
   */
  it("matches an order against a charge from before the window", async () => {
    stripeAnswers([chargeRow({ created: BEFORE })])

    const result = await reconcileAccount(aRun())

    expect(result.discrepancies).toBe(0)
    expect(recorded().discrepancies).toStrictEqual([])
  })

  /*
   * The grace is on the charges alone. Widening the order window too would
   * make every order in the overlap whose charge is older still an order with
   * no charge — a phantom order, for the sake of a boundary that had already
   * been handled.
   */
  it("asks for our own orders over the exact window, not the widened one", async () => {
    await reconcileAccount(aRun())

    expect(findForReconciliation).toHaveBeenCalledWith(ACCOUNT, WINDOW)
  })

  it("does not count a charge from the grace region as checked", async () => {
    stripeAnswers([chargeRow({ created: BEFORE })])

    expect((await reconcileAccount(aRun())).chargesChecked).toBe(0)
  })

  /*
   * The previous run already reported it. Reporting it again every hour for
   * a quarter of an hour would raise the same alert twice.
   */
  it("does not report a mismatch about a charge from the grace region", async () => {
    stripeAnswers([chargeRow({ created: BEFORE, amount: 99 })])

    expect((await reconcileAccount(aRun())).discrepancies).toBe(0)
  })

  /*
   * The larger reason. An account whose own charges are all unmatched would
   * otherwise spend the attribution ceiling on charges this run is not
   * answering for.
   */
  it("does not ask Stripe about an unmatched charge from the grace region", async () => {
    stripeAnswers([chargeRow({ created: BEFORE, payment_intent: "pi_unknown" })], {
      pageId: "page_1",
    })

    const result = await reconcileAccount(aRun())
    const urls = fetchMock.mock.calls.map((call) => (call as [string])[0])

    expect(urls.filter((url) => url.includes("payment_intents"))).toStrictEqual([])
    expect(result.discrepancies).toBe(1)
  })

  /*
   * The window is half-open: `start` is included. A charge at exactly the
   * boundary belongs to this run, and treating it as grace would hand it to a
   * run that has already finished.
   */
  it("counts a charge at the very moment the window opens", async () => {
    stripeAnswers([chargeRow({ created: Math.floor(WINDOW.start.getTime() / 1_000), amount: 99 })])

    const result = await reconcileAccount(aRun())

    expect(result.chargesChecked).toBe(1)
    expect(recordedKinds()).toStrictEqual(["amount_mismatch"])
  })

  it("still reports a mismatch about a charge inside the window", async () => {
    stripeAnswers([chargeRow({ amount: 99 })])

    await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual(["amount_mismatch"])
  })
})

describe("what it finds", () => {
  it("records an orphan for an unmatched charge Stripe says was ours", async () => {
    stripeAnswers([chargeRow({ payment_intent: "pi_unknown" })], { pageId: "page_1" })
    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })

    const result = await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual(["orphan_charge"])
    expect(result.discrepancies).toBe(1)
    // Counted apart from the rest: it is the one finding that means a customer
    // paid and we have no record, and the only one the spec pages for.
    expect(result.orphans).toBe(1)
  })

  it("records nothing for an unmatched charge Stripe says was the merchant's", async () => {
    stripeAnswers([chargeRow({ payment_intent: "pi_theirs" })], {})
    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })

    expect((await reconcileAccount(aRun())).discrepancies).toBe(0)
  })

  it("records a phantom order for an order with no charge", async () => {
    stripeAnswers([])

    await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual(["phantom_order"])
  })

  /*
   * A phantom order is a critical alert too, but it is not the one that means
   * money arrived and vanished, so it is not counted among the orphans.
   */
  it("does not count a phantom order as an orphan", async () => {
    stripeAnswers([])

    expect((await reconcileAccount(aRun())).orphans).toBe(0)
  })

  it("records everything it found in one row", async () => {
    stripeAnswers(
      [
        chargeRow({ id: "ch_wrong", payment_intent: "pi_wrong", amount: 1 }),
        chargeRow({ id: "ch_orphan", payment_intent: "pi_orphan" }),
      ],
      { pageId: "page_1" },
    )
    findForReconciliation.mockResolvedValue({
      orders: [
        order({ id: "ord_wrong", stripePaymentIntentId: "pi_wrong" }),
        order({ id: "ord_phantom", stripePaymentIntentId: "pi_gone" }),
      ],
      truncated: false,
    })

    await reconcileAccount(aRun())

    expect(recordedKinds().sort()).toStrictEqual([
      "amount_mismatch",
      "orphan_charge",
      "phantom_order",
    ])
    expect(record).toHaveBeenCalledTimes(1)
  })

  it("counts both sides of what it compared", async () => {
    stripeAnswers([chargeRow(), chargeRow({ id: "ch_2", payment_intent: "pi_2" })], {})
    findForReconciliation.mockResolvedValue({ orders: [order()], truncated: false })

    const result = await reconcileAccount(aRun())

    expect(result.chargesChecked).toBe(2)
    expect(result.ordersChecked).toBe(1)
  })
})

/**
 * The three ways an unmatched charge can go.
 *
 * A delivery still arriving means the order is on its way: ours, pending, and
 * not a discrepancy. No delivery at all leaves the question the attribution
 * answers — ours and lost, or the merchant's own. Getting the first one wrong
 * is what would page on-call about a payment that was recorded correctly four
 * minutes later.
 */
describe("a charge whose order is still on its way", () => {
  beforeEach(() => {
    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })
    stripeAnswers([chargeRow({ payment_intent: "pi_pending" })], { pageId: "page_1" })
  })

  it("is not an orphan, and not any other finding either", async () => {
    findArrivingPayments.mockResolvedValue(["pi_pending"])

    const result = await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual([])
    expect(result.discrepancies).toBe(0)
  })

  it("is counted and reported, since a backlog is worth seeing", async () => {
    findArrivingPayments.mockResolvedValue(["pi_pending"])

    const result = await reconcileAccount(aRun())

    expect(result.arriving).toBe(1)
    expect(recorded().chargesChecked).toBe(1)
    expect(recorded().lastError).toBeUndefined()
  })

  /*
   * Asked before the attribution rather than after. On an account whose retry
   * worker is behind, spending the two hundred calls on payments that are
   * merely late would leave none for the charges actually in question.
   */
  it("costs no attribution call", async () => {
    findArrivingPayments.mockResolvedValue(["pi_pending"])

    await reconcileAccount(aRun())

    const urls = fetchMock.mock.calls.map((call) => (call as [string])[0])

    expect(urls.filter((url) => url.includes("payment_intents"))).toStrictEqual([])
  })

  it("is an orphan once no delivery is coming for it", async () => {
    findArrivingPayments.mockResolvedValue([])

    const result = await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual(["orphan_charge"])
    expect(result.arriving).toBe(0)
  })

  it("asks about the payments behind the unmatched charges", async () => {
    findArrivingPayments.mockResolvedValue([])

    await reconcileAccount(aRun())

    expect(findArrivingPayments).toHaveBeenCalledWith(["pi_pending"], STARTED)
  })

  /*
   * The clock is the run's own, not the window's end. The question is whether
   * a delivery is coming now, which a window reconciled after the fact has
   * nothing to say about.
   */
  it("asks against the moment the run began, not the window it covers", async () => {
    findArrivingPayments.mockResolvedValue([])

    await reconcileAccount(aRun())

    const [, asked] = findArrivingPayments.mock.calls[0] as [string[], Date]

    expect(asked).toBe(STARTED)
  })

  it("sorts a window holding one of each", async () => {
    stripeAnswers(
      [
        chargeRow({ id: "ch_pending", payment_intent: "pi_pending" }),
        chargeRow({ id: "ch_lost", payment_intent: "pi_lost" }),
      ],
      { pageId: "page_1" },
    )
    findArrivingPayments.mockResolvedValue(["pi_pending"])

    const result = await reconcileAccount(aRun())

    expect(recorded().discrepancies).toMatchObject([
      { kind: "orphan_charge", stripeChargeId: "ch_lost" },
    ])
    expect(result.arriving).toBe(1)
  })

  it("asks nothing when every charge matched an order", async () => {
    findForReconciliation.mockResolvedValue({
      orders: [order({ stripePaymentIntentId: "pi_pending" })],
      truncated: false,
    })

    await reconcileAccount(aRun())

    expect(findArrivingPayments).toHaveBeenCalledWith([], STARTED)
  })

  /*
   * A charge in the grace region is the previous run's to answer for, so it is
   * not asked about here either — the same rule the attribution follows.
   */
  it("does not ask about a charge from the grace region", async () => {
    stripeAnswers([
      chargeRow({
        created: Math.floor(new Date("2026-06-15T10:50:00.000Z").getTime() / 1_000),
        payment_intent: "pi_earlier",
      }),
    ])
    findArrivingPayments.mockResolvedValue([])

    await reconcileAccount(aRun())

    expect(findArrivingPayments).toHaveBeenCalledWith([], STARTED)
  })
})

/**
 * What an operator sees.
 *
 * The report holds the findings; the log is where a run's shape is visible
 * while it happens. A backlog of payments still arriving appears nowhere else,
 * which is the whole reason it is counted.
 */
describe("the line a run leaves behind", () => {
  it("says how many payments are still on their way", async () => {
    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })
    stripeAnswers([chargeRow({ payment_intent: "pi_pending" })])
    findArrivingPayments.mockResolvedValue(["pi_pending"])

    await reconcileAccount(aRun())

    expect(info).toHaveBeenCalledWith(
      "reconciliation.account",
      expect.objectContaining({ arriving: 1, discrepancies: 0 }),
    )
  })

  it("is written at info when the window reconciled", async () => {
    await reconcileAccount(aRun())

    expect(info).toHaveBeenCalledWith("reconciliation.account", expect.anything())
    expect(error).not.toHaveBeenCalled()
  })

  /*
   * An orphan charge means a customer paid and we have no record, which is the
   * thing the whole architecture exists to prevent. It does not go out at the
   * same level as a clean run.
   */
  it("is written at error when a charge was orphaned", async () => {
    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })
    stripeAnswers([chargeRow({ payment_intent: "pi_lost" })], { pageId: "page_1" })
    findArrivingPayments.mockResolvedValue([])

    await reconcileAccount(aRun())

    expect(error).toHaveBeenCalledWith(
      "reconciliation.account",
      expect.objectContaining({ orphans: 1 }),
    )
    expect(info).not.toHaveBeenCalled()
  })

  it("is written at error when the run could not be completed", async () => {
    findForReconciliation.mockResolvedValue({ orders: [order()], truncated: true })

    await reconcileAccount(aRun())

    expect(error).toHaveBeenCalledWith("reconciliation.account", expect.anything())
  })

  /*
   * A phantom order is a critical alert too, but it is not the one that means
   * money arrived and vanished, and the level is keyed on orphans.
   */
  it("is written at info when the only finding is a phantom order", async () => {
    stripeAnswers([])

    await reconcileAccount(aRun())

    expect(info).toHaveBeenCalledWith(
      "reconciliation.account",
      expect.objectContaining({ discrepancies: 1, orphans: 0 }),
    )
  })
})

/**
 * A listing that cannot be trusted is never compared.
 *
 * Every one of these records a run, because an account nobody could check
 * and an account nobody checked must not look the same in the report.
 */
describe("a window that could not be reconciled", () => {
  it("records a failed run when Stripe refuses the listing", async () => {
    fetchMock.mockImplementation(
      () =>
        new Response(JSON.stringify({ error: { message: "No such account" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
    )

    const result = await reconcileAccount(aRun())

    expect(result.lastError).toContain("No such account")
    expect(recorded().lastError).toContain("No such account")
    expect(recorded()).toMatchObject({ chargesChecked: 0, ordersChecked: 0, discrepancies: [] })
  })

  it("records a failed run when the charges were truncated, and compares nothing", async () => {
    fetchMock.mockImplementation(
      (url: string) =>
        new Response(
          JSON.stringify(
            url.includes("/charges") ? { object: "list", data: [chargeRow()], has_more: true } : {},
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    )

    const result = await reconcileAccount(aRun())

    expect(result.lastError).toContain("more charges in the window than one run will read")
    expect(recorded().lastError).toContain("more charges in the window than one run will read")
    expect(result.chargesChecked).toBe(0)
    expect(findForReconciliation).not.toHaveBeenCalled()
  })

  it("records a failed run when our own orders were truncated", async () => {
    findForReconciliation.mockResolvedValue({ orders: [order()], truncated: true })

    const result = await reconcileAccount(aRun())

    expect(result.lastError).toContain("more orders in the window than one run will read")
    expect(recorded().lastError).toContain("more orders in the window than one run will read")
    expect(recorded().discrepancies).toStrictEqual([])
    // Nothing was compared, so nothing is known to be on its way either.
    expect(result.arriving).toBe(0)
  })

  /*
   * `stripeCall` throws on a 5xx rather than returning a refusal, and an
   * account recorded as unchecked is the point of the `failed` outcome.
   */
  it("records a failed run when Stripe is unreachable", async () => {
    fetchMock.mockImplementation(
      () =>
        new Response(JSON.stringify({ error: { message: "Bad gateway" } }), {
          status: 502,
          headers: { "content-type": "application/json" },
        }),
    )

    const result = await reconcileAccount(aRun())

    expect(result.lastError).toContain("could not be completed")
    // Our own error, not Stripe's body: `stripeCall` throws
    // `serviceUnavailable` on a 5xx rather than passing the response on.
    expect(recorded().lastError).toContain("Stripe is unavailable")
    expect(record).toHaveBeenCalledTimes(1)
  })

  /*
   * A reason and findings together is not a contradiction: a run can get part
   * way, establish an orphan, and then be refused the next intent.
   */
  it("keeps what the attribution established before it stopped", async () => {
    let asked = 0

    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/charges")) {
        return new Response(
          JSON.stringify({
            object: "list",
            data: [
              chargeRow({ id: "ch_a", payment_intent: "pi_a" }),
              chargeRow({ id: "ch_b", payment_intent: "pi_b" }),
            ],
            has_more: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      }

      asked += 1

      return asked === 1
        ? new Response(
            JSON.stringify({
              id: "pi_a",
              object: "payment_intent",
              status: "succeeded",
              amount_received: 10_000,
              currency: "gbp",
              metadata: { pageId: "page_1" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        : new Response(JSON.stringify({ error: { message: "No such payment intent" } }), {
            status: 404,
            headers: { "content-type": "application/json" },
          })
    })

    findForReconciliation.mockResolvedValue({ orders: [], truncated: false })

    const result = await reconcileAccount(aRun())

    expect(recordedKinds()).toStrictEqual(["orphan_charge"])
    expect(result.lastError).toContain("No such payment intent")
    expect(recorded().lastError).toContain("No such payment intent")
  })

  /*
   * There is nowhere left to record anything, so this is the one failure that
   * is allowed out.
   */
  it("raises a database that will not accept the run", async () => {
    record.mockRejectedValue(new Error("the report is unwritable"))

    await expect(reconcileAccount(aRun())).rejects.toThrow("the report is unwritable")
  })
})
