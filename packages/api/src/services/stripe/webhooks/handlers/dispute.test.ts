import type * as ObservabilityModule from "@checkout-studio/observability"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { EmailSender } from "../../../auth/email"
import type { StripeEvent } from "../event"

/**
 * A customer's bank asking for their money back.
 *
 * What is written comes from Stripe and never from the event, which is why
 * one handler serves both of § Disputes' events — so most of these run the
 * same event body against different answers from Stripe and check that the
 * order follows the dispute rather than the delivery. The rest is the two
 * kinds of ending: a dispute that is not ours, which is ordinary, and a
 * status we have never seen, which is not.
 */

const KEY = "sk_test_platform"

const DISPUTE = {
  id: "dp_1",
  object: "dispute",
  charge: "ch_1",
  payment_intent: "pi_1",
  amount: 10_000,
  currency: "gbp",
  reason: "fraudulent",
  status: "needs_response",
}

/** The merchant, as `findDisputeNotice` describes them. */
const NOTICE = {
  orderId: "ord_1",
  userId: "user_1",
  projectId: "prj_1",
  projectName: "Pottery",
  pageTitle: "Beginner's kiln",
  email: "owner@example.test",
  fullName: "Sam Rivers",
  emailVerified: true,
  currency: "gbp",
  total: 10_000,
  amountRefunded: 0,
}

const { recordDispute, findDisputeNotice, createNotification, info, warn } = vi.hoisted(() => ({
  recordDispute: vi.fn(),
  findDisputeNotice: vi.fn(),
  createNotification: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  orderRepository: { recordDispute, findDisputeNotice },
  notificationRepository: { create: createNotification },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, info, warn } }
})

const { handleChargeDispute } = await import("./dispute")
const { recordingSender } = await import("../../../auth/email")

let mail: ReturnType<typeof recordingSender>

const fetchMock = vi.fn()

/** The dispute as Stripe describes it when asked. */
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
    type: "charge.dispute.created",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: { id: "dp_1", status: "warning_closed" } } },
    createdAt: new Date("2026-06-15T12:00:00.000Z"),
    ...overrides,
  }
}

function run(overrides: Partial<StripeEvent> = {}, email: EmailSender = mail): Promise<void> {
  return handleChargeDispute(event(overrides), { secretKey: KEY, email })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  answers(DISPUTE)
  recordDispute.mockResolvedValue("recorded")
  findDisputeNotice.mockResolvedValue(NOTICE)
  createNotification.mockResolvedValue("ntf_1")
  mail = recordingSender()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a dispute against an order", () => {
  it("records where Stripe says the dispute stands, not what the event carries", async () => {
    // The event says `warning_closed`, which would leave the order
    // undisputed. Stripe says `needs_response`, which is an open dispute.
    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
    })
  })

  it("asks about the dispute the event names", async () => {
    await run({ payload: { data: { object: { id: "dp_other" } } } })

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect(url).toBe("https://api.stripe.com/v1/disputes/dp_other")
  })

  it("asks on the merchant's account, where a direct charge is disputed", async () => {
    await run()

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect((init.headers as Record<string, string>)["stripe-account"]).toBe("acct_merchant")
  })

  it("keys the order on the payment, not on the charge", async () => {
    await run()

    expect(recordDispute).toHaveBeenCalledWith(
      expect.objectContaining({ stripePaymentIntentId: "pi_1" }),
    )
  })

  it("says what it did, and which event woke it", async () => {
    await run()

    expect(info).toHaveBeenCalledWith("webhook.dispute.handled", {
      disputeId: "dp_1",
      intentId: "pi_1",
      type: "charge.dispute.created",
      status: "needs_response",
      disputeStatus: "open",
      outcome: "recorded",
    })
  })

  it("reaches the same place whichever event delivered it", async () => {
    // One handler for both, because the dispute is retrieved: the name of
    // the event that woke us is not information.
    await run({ type: "charge.dispute.closed" })

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
    })
  })

  it("settles the order when a `created` arrives after the dispute closed", async () => {
    // A redelivery. Keyed on the event's name it would have written `open`
    // over a settled order with no event left to clear it.
    answers({ ...DISPUTE, status: "lost" })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "lost",
    })
  })
})

describe("Stripe's seven statuses against an order's four", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["needs_response", "open"],
    ["under_review", "open"],
    ["warning_needs_response", "open"],
    ["warning_under_review", "open"],
    ["warning_closed", "none"],
    ["won", "won"],
    ["lost", "lost"],
  ]

  it.each(cases)("reads %s as %s", async (stripeStatus, disputeStatus) => {
    answers({ ...DISPUTE, status: stripeStatus })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus,
    })
  })

  it("leaves no dispute behind when an inquiry closes without becoming one", async () => {
    // The reason `none` is one of the four. An inquiry travels by the same
    // two events as a dispute does.
    answers({ ...DISPUTE, status: "warning_closed" })

    await run()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "none",
    })
  })
})

describe("a dispute that changes nothing", () => {
  it("ignores one against a charge that settled no payment of ours", async () => {
    answers({ ...DISPUTE, payment_intent: null })

    await run()

    expect(recordDispute).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith("webhook.dispute.not_ours", {
      disputeId: "dp_1",
      account: "acct_merchant",
    })
  })

  it("ignores a payment we made no order for", async () => {
    recordDispute.mockResolvedValue("unknown")

    await run()

    expect(info).toHaveBeenCalledWith("webhook.dispute.not_ours", {
      disputeId: "dp_1",
      intentId: "pi_1",
      account: "acct_merchant",
    })
  })

  it("does not raise a delivery that arrived behind the one that settled it", async () => {
    /*
     * The repository refused to reopen a settled dispute, which is the
     * correct outcome: failing the row would queue a retry that reaches
     * the same answer for ever.
     */
    recordDispute.mockResolvedValue("stale")

    await expect(run()).resolves.toBeUndefined()

    expect(info).toHaveBeenCalledWith("webhook.dispute.handled", {
      disputeId: "dp_1",
      intentId: "pi_1",
      type: "charge.dispute.created",
      status: "needs_response",
      disputeStatus: "open",
      outcome: "stale",
    })
  })

  it("does not look up a status for a dispute that is not ours", async () => {
    // A merchant's own dispute in some state we have not seen is not worth
    // failing a row over, so the payment is checked first.
    answers({ ...DISPUTE, payment_intent: null, status: "something_new" })

    await expect(run()).resolves.toBeUndefined()
  })
})

describe("telling the merchant", () => {
  it("writes to the address on the account that holds the order", async () => {
    await run()

    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0]?.to).toBe("owner@example.test")
  })

  it("looks the merchant up by the payment, as the order is keyed", async () => {
    await run()

    expect(findDisputeNotice).toHaveBeenCalledWith("pi_1")
  })

  it("says what was disputed, and by when it must be answered", async () => {
    answers({
      ...DISPUTE,
      evidence_details: { due_by: 1_798_761_540, has_evidence: false, past_due: false },
    })

    await run()

    expect(mail.sent[0]?.subject).toBe(
      "A payment on Pottery has been disputed — respond by 31 December 2026",
    )
  })

  it("composes from the order rather than from the event", async () => {
    await run()

    const body = mail.sent[0]?.text ?? ""

    expect(body).toContain("Beginner's kiln")
    expect(body).toContain("Sam Rivers")
    expect(body).toContain("ord_1")
    expect(body).toContain("£100.00")
  })

  it("carries Stripe's own word for why, as the message renders it", async () => {
    answers({ ...DISPUTE, reason: "product_not_received" })

    await run()

    expect(mail.sent[0]?.text).toContain("Reason given: product not received")
  })

  it("says who was told, without putting the address in the log", async () => {
    await run()

    expect(info).toHaveBeenCalledWith("webhook.dispute.merchant_told", {
      disputeId: "dp_1",
      intentId: "pi_1",
      reason: "fraudulent",
      evidenceDueBy: null,
      orderId: "ord_1",
      projectId: "prj_1",
      notificationId: "ntf_1",
    })

    const logged = JSON.stringify(info.mock.calls)

    expect(logged).not.toContain("owner@example.test")
  })

  it("tells them on a `closed` that reports a dispute still open", async () => {
    // Keyed on the state, not on the name of the event that woke us.
    await run({ type: "charge.dispute.closed" })

    expect(mail.sent).toHaveLength(1)
  })
})

describe("putting it in the dashboard", () => {
  it("addresses it to whoever owns the account, about the order", async () => {
    await run()

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        kind: "order.disputed",
        entityType: "Order",
        entityId: "ord_1",
        projectId: "prj_1",
      }),
    )
  })

  it("carries what a one-line notice needs", async () => {
    answers({
      ...DISPUTE,
      reason: "product_not_received",
      evidence_details: { due_by: 1_798_761_540 },
    })

    await run()

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          projectName: "Pottery",
          currency: "gbp",
          total: 10_000,
          reason: "product_not_received",
          evidenceDueBy: "2026-12-31T23:59:00.000Z",
        },
      }),
    )
  })

  it("says there is no deadline when Stripe gave none", async () => {
    await run()

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ evidenceDueBy: null }) }),
    )
  })

  it("keeps the customer out of it", async () => {
    /*
     * Their name and address live on the order, under the financial record's
     * retention. A notification row has no such story, so it carries none of
     * them.
     */
    await run()

    const [written] = createNotification.mock.calls[0] as [Record<string, unknown>]

    expect(JSON.stringify(written)).not.toContain("Sam Rivers")
    expect(JSON.stringify(written)).not.toContain("owner@example.test")
  })

  it("goes in before the email, because it is the channel that cannot fail", async () => {
    const order: string[] = []

    createNotification.mockImplementation(async () => {
      order.push("dashboard")

      return "ntf_1"
    })

    await run(
      {},
      {
        send: async () => {
          order.push("email")
        },
      },
    )

    expect(order).toStrictEqual(["dashboard", "email"])
  })

  it("fails the row when it cannot be written, so a retry can tell them", async () => {
    createNotification.mockRejectedValue(new Error("the database is down"))

    await expect(run()).rejects.toThrow("the database is down")
    expect(mail.sent).toHaveLength(0)
  })
})

describe("when nobody is told", () => {
  it("says nothing about a dispute that has already been settled", async () => {
    // A `created` redelivered late. Announcing a deadline for something
    // already lost is worse than saying nothing.
    answers({ ...DISPUTE, status: "lost" })

    await run()

    expect(mail.sent).toHaveLength(0)
    expect(findDisputeNotice).not.toHaveBeenCalled()
  })

  it("says nothing when an inquiry closed without becoming a dispute", async () => {
    answers({ ...DISPUTE, status: "warning_closed" })

    await run()

    expect(mail.sent).toHaveLength(0)
  })

  it("says nothing about a delivery that wrote nothing", async () => {
    recordDispute.mockResolvedValue("stale")

    await run()

    expect(mail.sent).toHaveLength(0)
    expect(findDisputeNotice).not.toHaveBeenCalled()
  })

  it("says nothing about a payment we made no order for", async () => {
    recordDispute.mockResolvedValue("unknown")

    await run()

    expect(mail.sent).toHaveLength(0)
  })

  it("writes to no address nobody has proven", async () => {
    /*
     * What the email carries is the merchant's own business — what the
     * project is called, what somebody paid, what they were called — and an
     * address nobody has proven may not be theirs.
     */
    findDisputeNotice.mockResolvedValue({ ...NOTICE, emailVerified: false })

    await run()

    expect(mail.sent).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith("webhook.dispute.address_unverified", {
      disputeId: "dp_1",
      intentId: "pi_1",
      reason: "fraudulent",
      evidenceDueBy: null,
      orderId: "ord_1",
      notificationId: "ntf_1",
    })
  })

  it("still puts it in the dashboard when the address is unproven", async () => {
    // Only the email stops there. Withholding both channels over a fault in
    // one of them is what this branch used to do.
    findDisputeNotice.mockResolvedValue({ ...NOTICE, emailVerified: false })

    await run()

    expect(createNotification).toHaveBeenCalledTimes(1)
  })

  it("does not fail the row when the order went away underneath it", async () => {
    // The write a moment ago proves a row was there. Nothing to retry
    // toward, so it is a line rather than a throw.
    findDisputeNotice.mockResolvedValue(null)

    await expect(run()).resolves.toBeUndefined()

    expect(mail.sent).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith("webhook.dispute.nobody_to_tell", {
      disputeId: "dp_1",
      intentId: "pi_1",
      reason: "fraudulent",
      evidenceDueBy: null,
    })
  })
})

describe("a notice that could not be sent", () => {
  const refusing: EmailSender = {
    send: () => Promise.reject(new Error("Resend refused the message: 500")),
  }

  it("fails the row, so a retry can tell them", async () => {
    // Not swallowed: a chargeback notice nobody receives is the thing this
    // path exists to prevent. A retry may tell them twice, which is the
    // direction worth erring in.
    await expect(run({}, refusing)).rejects.toThrow("Resend refused the message: 500")
  })

  it("leaves the order flagged anyway, because the status is the record", async () => {
    await expect(run({}, refusing)).rejects.toThrow()

    expect(recordDispute).toHaveBeenCalledWith({
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
    })
    expect(info).toHaveBeenCalledWith(
      "webhook.dispute.handled",
      expect.objectContaining({ outcome: "recorded" }),
    )
  })
})

describe("an event it cannot act on", () => {
  it("refuses one naming no dispute", async () => {
    await expect(run({ payload: { data: { object: {} } } })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses one with no data at all", async () => {
    await expect(run({ payload: {} })).rejects.toThrow("evt_1")
  })

  it("refuses one about no connected account", async () => {
    // There would be no account to ask Stripe on. The route rejects these
    // before anything is recorded, so the only way here is a caller that
    // skipped the check.
    await expect(run({ account: null })).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("raises a Stripe that will not describe the dispute", async () => {
    answers({ error: { message: "No such dispute" } }, 404)

    await expect(run()).rejects.toThrow("No such dispute")

    expect(recordDispute).not.toHaveBeenCalled()
  })

  it("raises a status it has never seen rather than guessing at one", async () => {
    // Guessing would write an invented state onto a financial record.
    answers({ ...DISPUTE, status: "needs_arbitration" })

    await expect(run()).rejects.toThrow("needs_arbitration")

    expect(recordDispute).not.toHaveBeenCalled()
  })

  it("does not read an inherited property as a status", async () => {
    // The status keys a plain object, and a plain object inherits
    // `toString`.
    answers({ ...DISPUTE, status: "toString" })

    await expect(run()).rejects.toThrow("toString")

    expect(recordDispute).not.toHaveBeenCalled()
  })
})
