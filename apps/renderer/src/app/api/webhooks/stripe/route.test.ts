import { createHmac } from "node:crypto"

import type * as ApiModule from "@checkout-studio/api"
import type { StripeEvent, WebhookHandlers } from "@checkout-studio/api"
import type { MetricLabels } from "@checkout-studio/observability"
import type * as ObservabilityModule from "@checkout-studio/observability"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Where Stripe tells us what actually happened.
 *
 * Three things are being tested. Nothing that cannot prove it came from
 * Stripe gets past the first step. Nothing is acknowledged that was not
 * written down, because Stripe stops retrying once it is. And the two
 * things that will arrive forever and can never be acted on — an account we
 * do not know, a delivery we already have — are acknowledged rather than
 * refused, so Stripe does not spend three days asking again.
 */

const SECRET = "test-webhook-secret-0123456789abcdef"
const OTHER = "test-webhook-secret-fedcba9876543210"

const NOW = new Date("2026-06-15T12:00:00.000Z")

const {
  projectsForAccount,
  record,
  dispatch,
  syncAccount,
  recordDispute,
  findDisputeNotice,
  createNotification,
  error,
  info,
  warn,
  deferred,
} = vi.hoisted(() => ({
  projectsForAccount: vi.fn(),
  record: vi.fn(),
  dispatch: vi.fn(),
  syncAccount: vi.fn(),
  recordDispute: vi.fn(),
  findDisputeNotice: vi.fn(),
  createNotification: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  /** Whatever the route handed to `after`, for a test to run when it likes. */
  deferred: [] as (() => Promise<void> | void)[],
}))

vi.mock("next/server", () => ({
  after: (callback: () => Promise<void> | void) => {
    deferred.push(callback)
  },
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  // The signature and the event reader are real, so a delivery is signed and
  // read exactly as Stripe's would be. Only the dispatch is watched.
  return { ...actual, dispatch }
})

/** Runs what the route deferred, as the platform would once the response is out. */
async function runDeferred(): Promise<void> {
  for (const callback of deferred) await callback()
}

vi.mock("@checkout-studio/database", () => ({
  stripeConnectionRepository: { projectsForAccount, syncAccount },
  webhookEventRepository: { record },
  orderRepository: { recordDispute, findDisputeNotice },
  notificationRepository: { create: createNotification },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, error, info, warn } }
})

vi.mock("../../../../env", () => ({
  getEnv: () => ({
    STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_SECRET_KEY: "sk_test_platform",
    RESEND_API_KEY: "re_live_route",
    EMAIL_FROM: "notices@example.test",
  }),
}))

const { POST } = await import("./route")

const { metricsSink } = await import("@checkout-studio/observability")

/**
 * The real metrics client, not a mock.
 *
 * The observability mock above spreads the actual module, so `metrics` is the
 * genuine one writing to the genuine in-memory sink. That is deliberate: the
 * label set is enforced by the client's own types, and a mocked client would
 * leave these tests passing against labels the real one would reject.
 */
function samplesNamed(name: string): { value: number; labels: MetricLabels }[] {
  return metricsSink
    .samples()
    .filter((sample) => sample.name === name)
    .map((sample) => ({ value: sample.value, labels: sample.labels }))
}

/** Three seconds before NOW, computed rather than guessed. */
const EVENT_CREATED = 1_781_524_797

const EVENT = {
  id: "evt_1",
  object: "event",
  type: "payment_intent.succeeded",
  account: "acct_merchant",
  created: EVENT_CREATED,
  data: { object: { id: "pi_1", amount: 10_000 } },
}

/** A request as Stripe makes one. */
function delivery(body: string, options: { secret?: string; at?: Date } = {}): Request {
  const timestamp = String(Math.floor((options.at ?? NOW).getTime() / 1000))
  const signature = createHmac("sha256", options.secret ?? SECRET)
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex")

  return new Request("https://shop.example/api/webhooks/stripe", {
    method: "POST",
    body,
    headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
  })
}

function unsigned(body: string): Request {
  return new Request("https://shop.example/api/webhooks/stripe", { method: "POST", body })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  projectsForAccount.mockResolvedValue(["prj_1"])
  record.mockResolvedValue(true)
  dispatch.mockResolvedValue("processed")
  deferred.length = 0
  metricsSink.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("a delivery Stripe signed", () => {
  it("is acknowledged", async () => {
    const response = await POST(delivery(JSON.stringify(EVENT)))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ received: true })
  })

  it("is written down with what the pipeline routes on", async () => {
    await POST(delivery(JSON.stringify(EVENT)))

    expect(record).toHaveBeenCalledWith({
      stripeEventId: "evt_1",
      source: "connect",
      stripeAccountId: "acct_merchant",
      type: "payment_intent.succeeded",
      payload: EVENT,
      stripePaymentIntentId: "pi_1",
      receivedAt: NOW,
    })
  })

  /*
   * The column reconciliation reads to tell a payment we have lost from one
   * whose order is still on its way. It is filled in here rather than by the
   * repository, because which field holds the intent depends on the event
   * type and that is Stripe's shape, not the database's.
   */
  it("records the payment a charge delivery is about as nothing", async () => {
    const charge = {
      id: "evt_2",
      object: "event",
      type: "charge.refunded",
      account: "acct_merchant",
      data: { object: { id: "ch_1", payment_intent: "pi_1" } },
    }

    await POST(delivery(JSON.stringify(charge)))

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ type: "charge.refunded", stripePaymentIntentId: null }),
    )
  })

  it("is verified against the bytes that arrived, not a reserialization", async () => {
    // The same event, written the way a sender happened to write it. A route
    // that parsed before verifying would never match a real delivery.
    const spaced = '{ "id": "evt_1",\n  "object": "event",\n  "type": "x",\n'
    const rest = '  "account": "acct_merchant",\n  "data": { "object": { "id": "pi_1" } } }'

    const response = await POST(delivery(spaced + rest))

    expect(response.status).toBe(200)
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: "x" }))
  })

  it("is recorded once however many projects the account serves", async () => {
    projectsForAccount.mockResolvedValue(["prj_1", "prj_2", "prj_3"])

    await POST(delivery(JSON.stringify(EVENT)))

    expect(record).toHaveBeenCalledTimes(1)
  })
})

describe("processing, once the response has gone", () => {
  it("is not done before the acknowledgement", async () => {
    /*
     * Stripe expects a response in seconds, and doing the work first makes
     * it retry a request that is already succeeding. The route hands the
     * work to `after`, so nothing has run by the time the 200 is built.
     */
    const response = await POST(delivery(JSON.stringify(EVENT)))

    expect(response.status).toBe(200)
    expect(dispatch).not.toHaveBeenCalled()
    expect(deferred).toHaveLength(1)
  })

  it("gives the event to the dispatcher afterwards", async () => {
    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    const [event, handlers] = dispatch.mock.calls[0] as [StripeEvent, WebhookHandlers]

    expect(event.id).toBe("evt_1")
    expect(Object.keys(handlers)).toEqual([
      "account.updated",
      "payment_intent.succeeded",
      "payment_intent.payment_failed",
      "payment_intent.requires_action",
      "payment_intent.canceled",
      "charge.refunded",
      "charge.dispute.created",
      "charge.dispute.closed",
    ])
  })

  it("gives both of the dispute events to the one handler", async () => {
    // The handler retrieves the dispute, so the name of the event that
    // woke it is not information. The map is the only place that says so.
    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    const [, handlers] = dispatch.mock.calls[0] as [StripeEvent, WebhookHandlers]

    expect(handlers["charge.dispute.created"]).toBeTypeOf("function")
    expect(handlers["charge.dispute.closed"]).toBeTypeOf("function")
  })

  it("binds the handlers to the platform key", async () => {
    /*
     * The only place that decides which key an `account.updated` is read
     * with. Nothing else can check it: the handler is a closure by the time
     * the dispatcher sees it.
     */
    const fetchMock = vi.fn(
      () =>
        new Response(JSON.stringify({ id: "acct_merchant", charges_enabled: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    )
    vi.stubGlobal("fetch", fetchMock)

    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    const [, handlers] = dispatch.mock.calls[0] as [StripeEvent, WebhookHandlers]
    await handlers["account.updated"]?.({
      ...EVENT,
      payload: {},
      createdAt: new Date(EVENT_CREATED * 1_000),
    })

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]

    expect((init.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer sk_test_platform",
    )
    expect(syncAccount).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it("binds the dispute handler to a sender built from this application's key", async () => {
    /*
     * The only place that can check it, for the reason above: by the time
     * the dispatcher holds the handler, the sender is inside a closure. A
     * package may not read the environment, so if the route did not build
     * this, nothing would.
     */
    recordDispute.mockResolvedValue("recorded")
    createNotification.mockResolvedValue("ntf_1")
    findDisputeNotice.mockResolvedValue({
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
    })

    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.startsWith("https://api.stripe.com")
              ? {
                  id: "dp_1",
                  payment_intent: "pi_1",
                  reason: "fraudulent",
                  status: "needs_response",
                }
              : {},
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    const [, handlers] = dispatch.mock.calls[0] as [StripeEvent, WebhookHandlers]
    await handlers["charge.dispute.created"]?.({
      ...EVENT,
      type: "charge.dispute.created",
      payload: { data: { object: { id: "dp_1" } } },
      createdAt: new Date(EVENT_CREATED * 1_000),
    })

    const sent = fetchMock.mock.calls.find(([url]) => url === "https://api.resend.com/emails")

    expect(sent).toBeDefined()

    const [, init] = sent as unknown as [string, RequestInit]

    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer re_live_route")
    expect(JSON.parse(String(init.body))).toMatchObject({
      from: "notices@example.test",
      to: "owner@example.test",
    })

    vi.unstubAllGlobals()
  })

  it("says what the dispatch came to", async () => {
    dispatch.mockResolvedValue("unhandled")

    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    expect(info).toHaveBeenCalledWith(
      "webhook.dispatched",
      expect.objectContaining({ outcome: "unhandled", stripeEventId: "evt_1" }),
    )
  })

  it("logs a failed handler as an error", async () => {
    dispatch.mockResolvedValue("failed")

    await POST(delivery(JSON.stringify(EVENT)))
    await runDeferred()

    expect(error).toHaveBeenCalledWith(
      "webhook.dispatched",
      expect.objectContaining({ outcome: "failed" }),
    )
  })

  it("keeps a dispatcher that threw out of the platform's logs", async () => {
    // Nothing here can change what Stripe was told, which is exactly why it
    // has to be caught: a payment that failed to process deserves a line in
    // our own logs rather than somebody else's.
    dispatch.mockRejectedValue(new Error("the database fell over"))

    await POST(delivery(JSON.stringify(EVENT)))

    await expect(runDeferred()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledWith(
      "webhook.dispatch_failed",
      expect.objectContaining({ message: "the database fell over" }),
    )
  })

  it("defers nothing for a duplicate", async () => {
    record.mockResolvedValue(false)

    await POST(delivery(JSON.stringify(EVENT)))

    expect(deferred).toHaveLength(0)
  })

  it("defers nothing for an account nobody connected", async () => {
    projectsForAccount.mockResolvedValue([])

    await POST(delivery(JSON.stringify(EVENT)))

    expect(deferred).toHaveLength(0)
  })
})

describe("a delivery that cannot prove it came from Stripe", () => {
  it("is refused when another secret signed it", async () => {
    const response = await POST(delivery(JSON.stringify(EVENT), { secret: OTHER }))

    expect(response.status).toBe(400)
    expect(error).toHaveBeenCalledWith(
      "webhook.signature_invalid",
      expect.objectContaining({ reason: "mismatch", source: "connect" }),
    )
    expect(record).not.toHaveBeenCalled()
  })

  it("is refused when it carries no signature at all", async () => {
    const response = await POST(unsigned(JSON.stringify(EVENT)))

    expect(response.status).toBe(400)
    expect(warn).toHaveBeenCalledWith(
      "webhook.signature_invalid",
      expect.objectContaining({ reason: "malformed" }),
    )
    expect(record).not.toHaveBeenCalled()
  })

  it("is refused when it was signed too long ago", async () => {
    const old = new Date(NOW.getTime() - 10 * 60 * 1000)

    const response = await POST(delivery(JSON.stringify(EVENT), { at: old }))

    expect(response.status).toBe(400)
    expect(warn).toHaveBeenCalledWith(
      "webhook.signature_invalid",
      expect.objectContaining({ reason: "stale" }),
    )
    expect(record).not.toHaveBeenCalled()
  })

  it("is never looked up or written down", async () => {
    await POST(delivery(JSON.stringify(EVENT), { secret: OTHER }))

    expect(projectsForAccount).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })
})

describe("a signed body that is not an event", () => {
  it("is refused rather than acknowledged", async () => {
    /*
     * Acknowledging would be a lie, because nothing was written down — and
     * a parse that fails today may succeed the moment somebody deploys a fix
     * for whatever changed under us, which is what Stripe's three days of
     * retries are for.
     */
    const response = await POST(delivery('{"object":"charge"}'))

    expect(response.status).toBe(400)
    expect(error).toHaveBeenCalledWith(
      "webhook.unreadable",
      expect.objectContaining({ reason: "malformed" }),
    )
    expect(record).not.toHaveBeenCalled()
  })

  it("is refused when it is not JSON", async () => {
    const response = await POST(delivery("not json at all"))

    expect(response.status).toBe(400)
    expect(error).toHaveBeenCalledWith(
      "webhook.unreadable",
      expect.objectContaining({ reason: "unreadable" }),
    )
  })
})

describe("an event we can do nothing with", () => {
  it("acknowledges an account nobody has connected", async () => {
    // A non-2xx would have Stripe asking again for three days to reach the
    // same answer.
    projectsForAccount.mockResolvedValue([])

    const response = await POST(delivery(JSON.stringify(EVENT)))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ignored: "account" })
    expect(record).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("webhook.account_unknown", expect.objectContaining({}))
  })

  it("acknowledges an event about the platform without looking anything up", async () => {
    // This endpoint is for connected accounts. An event with no account is
    // not one, and there is nothing to look up.
    const { account: _removed, ...platform } = EVENT

    const response = await POST(delivery(JSON.stringify(platform)))

    expect(await response.json()).toEqual({ ignored: "account" })
    expect(projectsForAccount).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })

  it("acknowledges one it already has", async () => {
    record.mockResolvedValue(false)

    const response = await POST(delivery(JSON.stringify(EVENT)))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ignored: "duplicate" })
    expect(info).toHaveBeenCalledWith("webhook.duplicate", expect.objectContaining({}))
  })
})

describe("an event that could not be written down", () => {
  it("is not acknowledged", async () => {
    /*
     * Stripe stops retrying once it has a 200. Acknowledging an event we
     * failed to persist is how a payment is lost with nothing left to say it
     * happened.
     */
    record.mockRejectedValue(new Error("the database fell over"))

    await expect(POST(delivery(JSON.stringify(EVENT)))).rejects.toThrow("the database fell over")
  })
})

/**
 * What an alert is written against.
 *
 * docs/observability.md § Alerting puts two P1 rules on this endpoint —
 * webhook lag p95 above a minute, and more than ten signature failures in five
 * minutes — so these are the numbers those rules read. A metric that is not
 * emitted makes its alert silent, which is indistinguishable from an alert
 * that is not firing.
 */
describe("what the endpoint measures", () => {
  it("counts a delivery it took, by event type", async () => {
    await POST(delivery(JSON.stringify(EVENT)))

    expect(samplesNamed("webhook_received_total")).toStrictEqual([
      { value: 1, labels: { event_type: "payment_intent.succeeded" } },
    ])
  })

  /*
   * Stripe did deliver it, and this counter measures what the endpoint
   * receives. The duplicate itself is visible in the log and in the response.
   */
  it("counts a duplicate delivery as received", async () => {
    record.mockResolvedValue(false)

    await POST(delivery(JSON.stringify(EVENT)))

    expect(samplesNamed("webhook_received_total")).toHaveLength(1)
  })

  it("records the lag between Stripe's stamp and our handler", async () => {
    await POST(delivery(JSON.stringify(EVENT)))

    expect(samplesNamed("webhook_lag_ms")).toStrictEqual([
      { value: 3_000, labels: { event_type: "payment_intent.succeeded" } },
    ])
  })

  /*
   * Measured from the moment the delivery arrived, not from the moment the
   * metric is written. Anything later folds our own verification and database
   * work into a figure that is meant to describe Stripe's delay, and the
   * alert on it is a p95 — so our own latency would sit inside the number
   * that is supposed to say whether Stripe is behind.
   */
  it("excludes our own work from the lag", async () => {
    projectsForAccount.mockImplementation(async () => {
      vi.advanceTimersByTime(5_000)

      return Promise.resolve(["prj_1"])
    })

    await POST(delivery(JSON.stringify(EVENT)))

    expect(samplesNamed("webhook_lag_ms")).toStrictEqual([
      { value: 3_000, labels: { event_type: "payment_intent.succeeded" } },
    ])
  })

  /*
   * A missing stamp counted as zero would drag a p95 down, which is to say it
   * would hide the backlog the metric exists to see coming. Stripe always
   * sends one, so this is about a body that is not quite what we expect.
   */
  it("records no lag at all when Stripe sent no stamp", async () => {
    const { created, ...unstamped } = EVENT

    expect(created).toBe(EVENT_CREATED)

    await POST(delivery(JSON.stringify(unstamped)))

    expect(samplesNamed("webhook_lag_ms")).toStrictEqual([])
    expect(samplesNamed("webhook_received_total")).toHaveLength(1)
  })

  /*
   * The two counters partition the deliveries rather than overlapping: one
   * counts what was taken, the other what was not. A delivery in both would
   * make the totals mean nothing.
   */
  it("counts a forged delivery as rejected and not as received", async () => {
    await POST(delivery(JSON.stringify(EVENT), { secret: "not-the-secret" }))

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "signature_mismatch" } },
    ])
    expect(samplesNamed("webhook_received_total")).toStrictEqual([])
  })

  /*
   * A header we could not read and a body that is not an event are both
   * "malformed" a step apart. One label value for both would make the
   * security alert on signature failures count scanners sending junk JSON.
   */
  it("tells a malformed signature apart from a malformed body", async () => {
    await POST(
      new Request("https://checkout.example.test/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "nonsense" },
        body: JSON.stringify(EVENT),
      }),
    )

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "signature_malformed" } },
    ])

    metricsSink.clear()

    await POST(delivery("{}"))

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "malformed" } },
    ])
  })

  it("counts a delivery that is not JSON at all", async () => {
    await POST(delivery("not json"))

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "unreadable" } },
    ])
  })

  it("counts a stale delivery", async () => {
    await POST(delivery(JSON.stringify(EVENT), { at: new Date(NOW.getTime() - 10 * 60 * 1_000) }))

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "signature_stale" } },
    ])
  })

  /*
   * Acknowledged with a 200 rather than refused, and still counted. An
   * endpoint quietly ignoring every delivery it receives must not look
   * identical to one processing them.
   */
  it("counts a delivery for an account nobody connected", async () => {
    projectsForAccount.mockResolvedValue([])

    await POST(delivery(JSON.stringify(EVENT)))

    expect(samplesNamed("webhook_rejected_total")).toStrictEqual([
      { value: 1, labels: { reason: "account_unknown" } },
    ])
    expect(samplesNamed("webhook_received_total")).toStrictEqual([])
  })

  /*
   * Ids are forbidden as metric labels, and this is the endpoint with the
   * most of them to hand: an event id, an account id, a payment intent id.
   */
  it("never labels a sample with an id", async () => {
    await POST(delivery(JSON.stringify(EVENT)))

    for (const sample of metricsSink.samples()) {
      expect(JSON.stringify(sample.labels)).not.toContain("evt_1")
      expect(JSON.stringify(sample.labels)).not.toContain("acct_merchant")
      expect(JSON.stringify(sample.labels)).not.toContain("pi_1")
    }
  })
})
