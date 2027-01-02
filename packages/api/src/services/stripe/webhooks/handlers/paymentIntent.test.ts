import type { MetricLabels } from "@checkout-studio/observability"
import type * as ObservabilityModule from "@checkout-studio/observability"
import { AppError } from "@checkout-studio/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "../event"

/**
 * Turning a payment that succeeded into an order.
 *
 * Three things are being tested. What is recorded comes from Stripe and from
 * the quote we froze, never from the event. A payment with no session of
 * ours is ignored rather than failed, because a merchant's own account is
 * theirs to take payments on. And anything that does not add up stops
 * everything, loudly, since both sides of every comparison are ours.
 */

const KEY = "sk_test_platform"
const NOW = new Date("2026-06-15T12:00:00.000Z")

const QUOTE = {
  quoteId: "qt_1",
  signature: "sig",
  expiresAt: "2026-06-15T12:15:00.000Z",
  currency: "GBP",
  lineItems: [
    {
      nodeId: "node_1",
      kind: "product",
      label: "A thing",
      quantity: 2,
      unitAmount: 4_000,
      amount: 8_000,
    },
  ],
  subtotal: 8_000,
  discount: 0,
  shipping: 500,
  tax: 1_500,
  total: 10_000,
  notices: [],
}

const SESSION = {
  id: "cs_1",
  pageId: "page_1",
  revisionId: "rev_1",
  quote: QUOTE,
}

const INTENT = {
  id: "pi_1",
  object: "payment_intent",
  status: "succeeded",
  amount: 10_000,
  amount_received: 10_000,
  currency: "gbp",
  metadata: { pageId: "page_1", revisionId: "rev_1", quoteId: "qt_1" },
  /** 2026-06-15T11:58:30Z — ninety seconds before the event says it was paid. */
  created: 1_781_524_710,
  // Expanded by the retrieval, which is where `method` comes from.
  payment_method: { id: "pm_1", object: "payment_method", type: "card" },
}

const { findByIntent, recordAttempt, record, info } = vi.hoisted(() => ({
  findByIntent: vi.fn(),
  recordAttempt: vi.fn(),
  record: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  checkoutSessionRepository: { findByIntent, recordAttempt },
  orderRepository: { record },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info } }
})

const { metricsSink } = await import("@checkout-studio/observability")

/**
 * The real metrics client, not a mock: the observability mock above spreads
 * the actual module, so the label set is enforced by the client's own types.
 */
function samplesNamed(name: string): { value: number; labels: MetricLabels }[] {
  return metricsSink
    .samples()
    .filter((sample) => sample.name === name)
    .map((sample) => ({ value: sample.value, labels: sample.labels }))
}

const {
  handlePaymentCanceled,
  handlePaymentFailed,
  handlePaymentRequiresAction,
  handlePaymentSucceeded,
} = await import("./paymentIntent")

const fetchMock = vi.fn()

/** The intent as Stripe describes it when asked. */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

function event(overrides: Partial<StripeEvent> = {}): StripeEvent {
  return {
    id: "evt_1",
    type: "payment_intent.succeeded",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: { id: "pi_1", amount_received: 1 } } },
    createdAt: new Date("2026-06-15T12:00:00.000Z"),
    ...overrides,
  }
}

function run(overrides: Partial<StripeEvent> = {}): Promise<void> {
  return handlePaymentSucceeded(event(overrides), { secretKey: KEY, now: NOW })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  answers(INTENT)
  findByIntent.mockResolvedValue(SESSION)
  recordAttempt.mockResolvedValue("recorded")
  record.mockResolvedValue({ id: "ord_1", created: true })
  metricsSink.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a payment that becomes an order", () => {
  it("is recorded with the lines that were quoted", async () => {
    await run()

    expect(record).toHaveBeenCalledWith({
      checkoutSessionId: "cs_1",
      pageId: "page_1",
      revisionId: "rev_1",
      stripeAccountId: "acct_merchant",
      stripePaymentIntentId: "pi_1",
      currency: "GBP",
      subtotal: 8_000,
      discount: 0,
      tax: 1_500,
      shipping: 500,
      total: 10_000,
      items: QUOTE.lineItems,
    })
  })

  it("asks Stripe what was taken rather than reading the event", async () => {
    /*
     * The event says one thing and Stripe another. What is stored has to be
     * Stripe's, or a replayed delivery could write any total it liked.
     */
    await run({
      payload: { data: { object: { id: "pi_1", amount_received: 50, currency: "usd" } } },
    })

    const [url] = fetchMock.mock.calls[0] as [string]

    expect(url).toContain("pi_1")
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ total: 10_000 }))
  })

  it("says a new order is new", async () => {
    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.order.created",
      expect.objectContaining({
        orderId: "ord_1",
      }),
    )
  })

  it("says a repeat delivery is not", async () => {
    // What a confirmation email will hang off. A second delivery reading as
    // a fresh order in the log would hide the thing the constraint proves.
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.order.duplicate",
      expect.objectContaining({
        orderId: "ord_1",
      }),
    )
  })
})

describe("a payment that is not ours", () => {
  it("is ignored rather than failed", async () => {
    /*
     * A merchant's own account is theirs to take payments on, from their
     * dashboard or from another integration entirely, and those arrive here
     * looking exactly like this.
     */
    findByIntent.mockResolvedValue(null)

    await expect(run()).resolves.toBeUndefined()

    expect(record).not.toHaveBeenCalled()
  })

  it("is said out loud, because the other thing that looks like this is worse", async () => {
    findByIntent.mockResolvedValue(null)

    await run()

    expect(info).toHaveBeenCalledWith(
      "webhook.payment.not_ours",
      expect.objectContaining({ intentId: "pi_1" }),
    )
  })
})

describe("a payment that does not add up", () => {
  it("stops, with the code the spec names", async () => {
    answers({ ...INTENT, amount_received: 9_000 })

    await expect(run()).rejects.toMatchObject({
      code: "PAYMENT_AMOUNT_MISMATCH",
      severity: "critical",
      recoverability: "fatal",
    })

    expect(record).not.toHaveBeenCalled()
  })

  it("keeps what disagreed, for whoever reads the row", async () => {
    answers({ ...INTENT, amount_received: 9_000 })

    const error = await run().catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).message).toContain("9000")
    expect((error as AppError).context["reason"]).toBe("amount")
  })

  it("stops when the payment names another page", async () => {
    answers({ ...INTENT, metadata: { pageId: "page_2", revisionId: "rev_1" } })

    await expect(run()).rejects.toMatchObject({ code: "PAYMENT_AMOUNT_MISMATCH" })
    expect(record).not.toHaveBeenCalled()
  })

  it("stops when the session kept no quote", async () => {
    findByIntent.mockResolvedValue({ ...SESSION, quote: null })

    await expect(run()).rejects.toMatchObject({ code: "PAYMENT_AMOUNT_MISMATCH" })
    expect(record).not.toHaveBeenCalled()
  })
})

describe("an event it cannot act on", () => {
  it("refuses one naming no payment intent", async () => {
    await expect(run({ payload: { data: { object: {} } } })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses one with no data at all", async () => {
    await expect(run({ payload: {} })).rejects.toThrow("evt_1")
  })

  it("refuses one about no connected account", async () => {
    // The route rejects these before anything is recorded, so the only way
    // here is a caller that skipped the check.
    await expect(run({ account: null })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("raises a Stripe that will not describe the payment", async () => {
    answers({ error: { message: "No such payment_intent" } }, 404)

    await expect(run()).rejects.toThrow("No such payment_intent")

    expect(findByIntent).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })
})

/**
 * The three that are not a success.
 *
 * Each is one write and the repository decides whether it lands, so what is
 * tested here is the mapping — which event means which status — and that
 * nothing asks Stripe anything, since none of them reads an amount.
 */
describe("a payment that did not become an order", () => {
  function attempt(type: string, payload: Record<string, unknown> = {}) {
    return {
      ...event(),
      type,
      payload: { id: "evt_1", data: { object: { id: "pi_1" } }, ...payload },
    }
  }

  it("reopens the session when the card is declined", async () => {
    // Not the end of a checkout: the intent stays confirmable and the
    // customer reaches for another card.
    await handlePaymentFailed(attempt("payment_intent.payment_failed"))

    expect(recordAttempt).toHaveBeenCalledWith("pi_1", "open")
  })

  it("marks it pending when the bank wants the customer to verify", async () => {
    await handlePaymentRequiresAction(attempt("payment_intent.requires_action"))

    expect(recordAttempt).toHaveBeenCalledWith("pi_1", "processing")
  })

  it("abandons it when the intent is canceled", async () => {
    await handlePaymentCanceled(attempt("payment_intent.canceled"))

    expect(recordAttempt).toHaveBeenCalledWith("pi_1", "abandoned")
  })

  it("asks Stripe nothing, there being no amount to check", async () => {
    await handlePaymentFailed(attempt("payment_intent.payment_failed"))

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("writes no order", async () => {
    await handlePaymentCanceled(attempt("payment_intent.canceled"))

    expect(record).not.toHaveBeenCalled()
  })

  it("reads the intent from the payload, not from the amount it carries", async () => {
    await handlePaymentFailed(
      attempt("payment_intent.payment_failed", {
        data: { object: { id: "pi_other", amount: 1 } },
      }),
    )

    expect(recordAttempt).toHaveBeenCalledWith("pi_other", "open")
  })

  it("says so when the payment is somebody else's", async () => {
    // A merchant's own account is theirs to take payments on, and those
    // events arrive here looking exactly like ours.
    recordAttempt.mockResolvedValue("unknown")

    await handlePaymentCanceled(attempt("payment_intent.canceled"))

    expect(info).toHaveBeenCalledWith("webhook.payment.not_ours", {
      intentId: "pi_1",
      account: "acct_merchant",
    })
  })

  it("does not raise a session that was already decided", async () => {
    /*
     * The race: a failed and a succeeded event for one intent, delivered
     * together when a retry on it goes through. The repository refused the
     * move, which is the correct outcome and not an error.
     */
    recordAttempt.mockResolvedValue("decided")

    await expect(
      handlePaymentFailed(attempt("payment_intent.payment_failed")),
    ).resolves.toBeUndefined()

    expect(info).toHaveBeenCalledWith("webhook.payment.attempt", {
      intentId: "pi_1",
      type: "payment_intent.payment_failed",
      status: "open",
      outcome: "decided",
    })
  })

  it("logs the move it made", async () => {
    await handlePaymentRequiresAction(attempt("payment_intent.requires_action"))

    expect(info).toHaveBeenCalledWith("webhook.payment.attempt", {
      intentId: "pi_1",
      type: "payment_intent.requires_action",
      status: "processing",
      outcome: "recorded",
    })
  })

  it("refuses one naming no payment intent", async () => {
    await expect(
      handlePaymentFailed(attempt("payment_intent.payment_failed", { data: { object: {} } })),
    ).rejects.toThrow("evt_1")

    expect(recordAttempt).not.toHaveBeenCalled()
  })

  it("acts on an event about no connected account, having nothing to check it against", async () => {
    // Unlike the success path, which needs the account to ask Stripe about
    // the intent and to stamp the order with it.
    await handlePaymentCanceled({ ...attempt("payment_intent.canceled"), account: null })

    expect(recordAttempt).toHaveBeenCalledWith("pi_1", "abandoned")
  })
})

/**
 * What the alert rules on failed payments read.
 *
 * The classifier is tested where it lives. What is left here is that the
 * handler actually emits, with the label the alerts are keyed on, and that it
 * does so on the paths where `moveSession` returns early — a counter that went
 * quiet when something was wrong with the sessions would go quiet exactly when
 * the P1 rule most needs to fire.
 */
describe("what a failed payment is counted as", () => {
  function failedWith(error: Record<string, unknown>) {
    return {
      ...event(),
      type: "payment_intent.payment_failed",
      payload: { id: "evt_1", data: { object: { id: "pi_1", last_payment_error: error } } },
    }
  }

  it("counts an issuer decline as a decline, by the issuer's own code", async () => {
    await handlePaymentFailed(
      failedWith({ code: "card_declined", decline_code: "insufficient_funds" }),
    )

    expect(samplesNamed("payment_failed_total")).toStrictEqual([
      { value: 1, labels: { decline_code: "insufficient_funds", outcome: "declined" } },
    ])
  })

  it("counts a processing error as an error", async () => {
    await handlePaymentFailed(failedWith({ code: "processing_error" }))

    expect(samplesNamed("payment_failed_total")).toStrictEqual([
      { value: 1, labels: { decline_code: "processing_error", outcome: "errored" } },
    ])
  })

  it("counts an unfinished bank challenge as neither", async () => {
    await handlePaymentFailed(failedWith({ code: "authentication_required" }))

    expect(samplesNamed("payment_failed_total")[0]?.labels.outcome).toBe("unverified")
  })

  /*
   * `moveSession` returns early here, and the failure still happened. A
   * counter placed after that return would stop counting at the moment the
   * sessions stopped matching the payments.
   */
  it("counts a failure on a payment that is not ours", async () => {
    recordAttempt.mockResolvedValue("unknown")

    await handlePaymentFailed(failedWith({ code: "processing_error" }))

    expect(samplesNamed("payment_failed_total")).toHaveLength(1)
  })

  it("counts a failure on a session that was already decided", async () => {
    recordAttempt.mockResolvedValue("decided")

    await handlePaymentFailed(failedWith({ code: "processing_error" }))

    expect(samplesNamed("payment_failed_total")).toHaveLength(1)
  })

  it("counts a failure Stripe did not describe", async () => {
    await handlePaymentFailed({
      ...event(),
      type: "payment_intent.payment_failed",
      payload: { id: "evt_1", data: { object: { id: "pi_1" } } },
    })

    expect(samplesNamed("payment_failed_total")).toStrictEqual([
      { value: 1, labels: { decline_code: "unknown", outcome: "errored" } },
    ])
  })

  /*
   * docs/error-handling.md § Decline Mapping: "the raw decline code is logged,
   * it is never shown". A label and a log field are both places it may be.
   */
  it("never labels a sample with a payment id", async () => {
    await handlePaymentFailed(failedWith({ code: "card_declined" }))

    for (const sample of metricsSink.samples()) {
      expect(JSON.stringify(sample.labels)).not.toContain("pi_1")
      expect(JSON.stringify(sample.labels)).not.toContain("evt_1")
    }
  })

  /*
   * `moveSession` throws on an event naming no intent, and the failure still
   * happened. Counting after it would lose exactly the deliveries that are
   * malformed, which is a population worth seeing rather than one to drop.
   */
  it("counts a failure whose event names no payment, then still refuses it", async () => {
    const malformed = {
      ...event(),
      type: "payment_intent.payment_failed",
      payload: { id: "evt_1", data: { object: { last_payment_error: { code: "api_error" } } } },
    }

    await expect(handlePaymentFailed(malformed)).rejects.toThrow("names no payment intent")

    expect(samplesNamed("payment_failed_total")).toStrictEqual([
      { value: 1, labels: { decline_code: "api_error", outcome: "errored" } },
    ])
  })

  it("counts nothing when the payment succeeded", async () => {
    await run()

    expect(samplesNamed("payment_failed_total")).toStrictEqual([])
  })
})

/**
 * What an executive dashboard reads as revenue.
 *
 * Counted once per payment rather than once per delivery. Stripe retries, and
 * the unique constraint answers a duplicate with the order that already
 * exists — so a merchant who had one delivery retried must not look like one
 * who took two payments.
 */
describe("what a successful payment is counted as", () => {
  it("counts the payment, by currency and how they paid", async () => {
    await run()

    expect(samplesNamed("payment_succeeded_total")).toStrictEqual([
      { value: 1, labels: { currency: "gbp", method: "card" } },
    ])
  })

  /*
   * A contract about the label, not about Stripe. One currency arriving
   * written two ways would become two series in the metrics store, and a
   * dashboard adding up revenue would quietly show half of it.
   */
  it("labels the currency in lower case whatever Stripe sent", async () => {
    answers({ ...INTENT, currency: "GBP" })

    await run()

    expect(samplesNamed("payment_succeeded_total")[0]?.labels.currency).toBe("gbp")
  })

  it("counts a wallet as the wallet, not as a card", async () => {
    answers({
      ...INTENT,
      payment_method: { type: "card", card: { wallet: { type: "apple_pay" } } },
    })

    await run()

    expect(samplesNamed("payment_succeeded_total")[0]?.labels.method).toBe("apple_pay")
  })

  /*
   * The whole reason the constraint exists, in the one number where double
   * counting would look like money.
   */
  it("counts nothing a second time when the delivery is a duplicate", async () => {
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(samplesNamed("payment_succeeded_total")).toStrictEqual([])
  })

  it("counts nothing when the payment could not be verified", async () => {
    answers({ ...INTENT, amount_received: 1 })

    await expect(run()).rejects.toThrow()

    expect(samplesNamed("payment_succeeded_total")).toStrictEqual([])
  })

  it("counts nothing when the payment is not ours", async () => {
    findByIntent.mockResolvedValue(null)

    await run()

    expect(samplesNamed("payment_succeeded_total")).toStrictEqual([])
  })

  it("never labels a sample with an id", async () => {
    await run()

    for (const sample of metricsSink.samples()) {
      expect(JSON.stringify(sample.labels)).not.toContain("pi_1")
      expect(JSON.stringify(sample.labels)).not.toContain("ord_1")
    }
  })
})

/**
 * The worst case in the system.
 *
 * docs/error-handling.md § Order Creation Failure: "the customer was charged,
 * but our order write failed". docs/observability.md § Alerting pages on-call
 * for a single one of these rather than on a rate, so the counter firing at
 * all is the alert — which makes "does it fire" the whole of what matters
 * here.
 */
describe("a payment that did not become an order", () => {
  it("counts the order that did write", async () => {
    await run()

    expect(samplesNamed("order_created_total")).toStrictEqual([{ value: 1, labels: {} }])
  })

  it("counts no order for a duplicate delivery", async () => {
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(samplesNamed("order_created_total")).toStrictEqual([])
  })

  /*
   * Caught to be classified and re-raised. The delivery is still marked
   * failed and the retry worker still comes back for it, which is the response
   * the spec sets out — the wrapper only adds a code an alert can key on,
   * since a raw database error carries none.
   */
  it("counts a write that would not land, and raises it as a retryable failure", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toMatchObject({
      code: "ORDER_CREATION_FAILED",
      severity: "critical",
      recoverability: "retryable",
    })

    expect(samplesNamed("order_creation_failed_total")).toStrictEqual([
      { value: 1, labels: { error_code: "ORDER_CREATION_FAILED" } },
    ])
  })

  it("keeps what the database said, for whoever reads the log", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toThrow("deadlock detected")
  })

  it("does not throw over a rejection that was never an Error", async () => {
    record.mockRejectedValue("connection reset")

    await expect(run()).rejects.toMatchObject({ code: "ORDER_CREATION_FAILED" })
    expect(samplesNamed("order_creation_failed_total")).toHaveLength(1)
  })

  it("counts no order when the write failed", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toThrow()

    expect(samplesNamed("order_created_total")).toStrictEqual([])
    expect(samplesNamed("payment_succeeded_total")).toStrictEqual([])
  })

  /*
   * The same outcome for the customer — money taken, no order — and a
   * different cause, so the same counter with a different code. The mismatch
   * stays fatal: two records of ours disagreeing will disagree the same way
   * for ever, and retrying it would only repeat the alert.
   */
  it("counts a payment that could not be verified, under its own code", async () => {
    answers({ ...INTENT, amount_received: 1 })

    await expect(run()).rejects.toMatchObject({
      code: "PAYMENT_AMOUNT_MISMATCH",
      recoverability: "fatal",
    })

    expect(samplesNamed("order_creation_failed_total")).toStrictEqual([
      { value: 1, labels: { error_code: "PAYMENT_AMOUNT_MISMATCH" } },
    ])
  })

  it("counts nothing failed when the order wrote", async () => {
    await run()

    expect(samplesNamed("order_creation_failed_total")).toStrictEqual([])
  })

  /*
   * Not ours, so there is nothing to fail. Counting it would put every
   * payment a merchant takes through their own integration into a P1 alert.
   */
  it("counts nothing for a payment that is not ours", async () => {
    findByIntent.mockResolvedValue(null)

    await run()

    expect(samplesNamed("order_creation_failed_total")).toStrictEqual([])
    expect(samplesNamed("order_created_total")).toStrictEqual([])
  })

  it("never labels a sample with an id", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toThrow()

    for (const sample of metricsSink.samples()) {
      expect(JSON.stringify(sample.labels)).not.toContain("pi_1")
    }
  })
})

/**
 * How long the payment took.
 *
 * From the moment we told Stripe what to charge to the moment Stripe recorded
 * it as paid — both Stripe's own clocks, so the interval holds the customer
 * reaching for a card, the issuer and any bank challenge, and holds none of
 * our delivery or processing latency. That is `webhook_lag_ms`, and folding
 * the two together would leave neither able to answer what it is for.
 */
describe("how long a payment took", () => {
  it("measures from the intent to the event that says it was paid", async () => {
    await run()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([{ value: 90_000, labels: {} }])
  })

  /*
   * Our own clock is deliberately not either end. A delivery retried for an
   * hour would otherwise report an hour-long payment, and the retry backlog is
   * already measured where it belongs.
   */
  it("is unchanged by how late the delivery was handled", async () => {
    await handlePaymentSucceeded(event(), {
      secretKey: KEY,
      now: new Date("2026-06-15T18:00:00.000Z"),
    })

    expect(samplesNamed("payment_duration_ms")[0]?.value).toBe(90_000)
  })

  it("records nothing when Stripe did not say when the intent was made", async () => {
    answers({ ...INTENT, created: undefined })

    await run()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([])
    // The order is still recorded: a measurement is not worth refusing one.
    expect(samplesNamed("order_created_total")).toHaveLength(1)
  })

  it("records nothing when the event carries no stamp", async () => {
    await handlePaymentSucceeded(event({ createdAt: null }), { secretKey: KEY, now: NOW })

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([])
    expect(samplesNamed("order_created_total")).toHaveLength(1)
  })

  /*
   * A negative duration is not a fast payment. It means two Stripe clocks
   * disagreed, and a histogram has nowhere sensible to put it.
   */
  it("records nothing when the two stamps run backwards", async () => {
    answers({ ...INTENT, created: 1_781_524_900 })

    await run()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([])
  })

  it("records a payment that took no measurable time at all", async () => {
    answers({ ...INTENT, created: 1_781_524_800 })

    await run()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([{ value: 0, labels: {} }])
  })

  it("records nothing for a duplicate delivery", async () => {
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([])
  })

  it("records nothing when the order could not be written", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toThrow()

    expect(samplesNamed("payment_duration_ms")).toStrictEqual([])
  })
})

/**
 * The part of the funnel the server can see.
 *
 * docs/observability.md § Checkout & Payments has four of these and the
 * server observes three. A view is a render and never reaches us; of the
 * abandonment stages, only the payment step does, because a browser closing a
 * tab earlier leaves no trace here.
 */
describe("the checkout funnel, as far as the server sees it", () => {
  it("counts a completed checkout when the order wrote", async () => {
    await run()

    expect(samplesNamed("checkout_completed_total")).toStrictEqual([{ value: 1, labels: {} }])
  })

  /*
   * The counter `checkout_start_total` is divided into. Counting a retried
   * delivery twice would put the conversion rate above one.
   */
  it("counts no completion for a duplicate delivery", async () => {
    record.mockResolvedValue({ id: "ord_1", created: false })

    await run()

    expect(samplesNamed("checkout_completed_total")).toStrictEqual([])
  })

  it("counts no completion when the order could not be written", async () => {
    record.mockRejectedValue(new Error("deadlock detected"))

    await expect(run()).rejects.toThrow()

    expect(samplesNamed("checkout_completed_total")).toStrictEqual([])
  })

  it("counts an abandonment at the payment step when the intent is cancelled", async () => {
    await handlePaymentCanceled({
      ...event(),
      type: "payment_intent.canceled",
      payload: { id: "evt_1", data: { object: { id: "pi_1" } } },
    })

    expect(samplesNamed("checkout_abandoned_total")).toStrictEqual([
      { value: 1, labels: { stage: "paying" } },
    ])
  })

  /*
   * A cancelled intent is a customer who reached the payment step whether or
   * not we hold a session for it, and the session lookup is not what decides
   * that. Counting only the ones we matched would undercount abandonment by
   * exactly the sessions that went wrong.
   */
  it("counts the abandonment even when no session matched", async () => {
    recordAttempt.mockResolvedValue("unknown")

    await handlePaymentCanceled({
      ...event(),
      type: "payment_intent.canceled",
      payload: { id: "evt_1", data: { object: { id: "pi_1" } } },
    })

    expect(samplesNamed("checkout_abandoned_total")).toHaveLength(1)
  })

  /*
   * `moveSession` throws on an event naming no intent, and the customer still
   * abandoned the checkout. Counting afterwards would lose exactly the
   * deliveries that are malformed, which is a population worth seeing.
   */
  it("counts the abandonment whose event names no payment, then still refuses it", async () => {
    const malformed = {
      ...event(),
      type: "payment_intent.canceled",
      payload: { id: "evt_1", data: { object: {} } },
    }

    await expect(handlePaymentCanceled(malformed)).rejects.toThrow("names no payment intent")

    expect(samplesNamed("checkout_abandoned_total")).toStrictEqual([
      { value: 1, labels: { stage: "paying" } },
    ])
  })

  it("counts no abandonment when a payment merely failed", async () => {
    await handlePaymentFailed({
      ...event(),
      type: "payment_intent.payment_failed",
      payload: {
        id: "evt_1",
        data: { object: { id: "pi_1", last_payment_error: { code: "card_declined" } } },
      },
    })

    expect(samplesNamed("checkout_abandoned_total")).toStrictEqual([])
  })

  it("counts no abandonment when a payment succeeded", async () => {
    await run()

    expect(samplesNamed("checkout_abandoned_total")).toStrictEqual([])
  })
})
