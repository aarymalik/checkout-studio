import { createHmac } from "node:crypto"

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

const { projectsForAccount, record, error, info, warn } = vi.hoisted(() => ({
  projectsForAccount: vi.fn(),
  record: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@checkout-studio/database", () => ({
  stripeConnectionRepository: { projectsForAccount },
  webhookEventRepository: { record },
}))

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, error, info, warn } }
})

vi.mock("../../../../env", () => ({
  getEnv: () => ({ STRIPE_WEBHOOK_SECRET: SECRET }),
}))

const { POST } = await import("./route")

const EVENT = {
  id: "evt_1",
  object: "event",
  type: "payment_intent.succeeded",
  account: "acct_merchant",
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
      receivedAt: NOW,
    })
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
