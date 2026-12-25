import type * as ApiModule from "@checkout-studio/api"
import type { EvidenceOutcome } from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of collecting a dispute's evidence.
 *
 * Only what is true over HTTP and nowhere else: that the package comes back
 * whole, that an order which is not the caller's is indistinguishable from
 * one that does not exist, and that the order id in the path is the one
 * asked about. What goes in the package and what the read leaves behind are
 * `assembleDisputeEvidence`'s, tested against a real database there, so
 * nothing here reaches one.
 */

const { assembleDisputeEvidence, rateLimit } = vi.hoisted(() => ({
  assembleDisputeEvidence: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return {
    ...actual,
    authenticate: async () => ({ userId: "user_1" }),
    assembleDisputeEvidence,
  }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

const { GET } = await import("./route")

const PARAMS = { params: Promise.resolve({ orderId: "ord_abc12345" }) }

const PACKAGE = {
  orderId: "ord_abc12345",
  projectId: "prj_1",
  pageId: "page_1",
  stripePaymentIntentId: "pi_1",
  stripeAccountId: "acct_merchant",
  currency: "GBP",
  total: 10_000,
  amountRefunded: 0,
  status: "paid",
  disputeStatus: "open",
  paidAt: new Date("2026-12-01T10:00:00.000Z"),
  ip: "203.0.113.7",
  userAgent: "Mozilla/5.0",
  formData: { email: "buyer@example.test" },
  items: [
    {
      nodeId: "node_1",
      kind: "product",
      label: "Kiln",
      quantity: 1,
      unitAmount: 10_000,
      amount: 10_000,
    },
  ],
  revision: {
    id: "rev_1",
    number: 3,
    schema: { as: "published" },
    theme: { tone: "calm" },
    symbols: {},
    schemaVersion: "1.2.0",
    rendererVersion: "2.0.0",
    contentHash: "sha256:abc",
    publishedAt: new Date("2026-11-30T09:00:00.000Z"),
  },
} as unknown as Extract<EvidenceOutcome, { ok: true }>["evidence"]

function request(): Request {
  return new Request("http://localhost/api/orders/ord_abc12345/evidence")
}

async function envelope(response: Response) {
  return (await response.json()) as {
    data: { evidence: Record<string, unknown> } | null
    error: { code: string; message: string } | null
  }
}

beforeEach(() => {
  assembleDisputeEvidence.mockReset()
  assembleDisputeEvidence.mockResolvedValue({ ok: true, evidence: PACKAGE })
  rateLimit.mockReset()
  rateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfter: 0 })
})

describe("the package a merchant collects", () => {
  it("answers with it whole", async () => {
    const response = await GET(request(), PARAMS)

    expect(response.status).toBe(200)

    const { evidence } = (await envelope(response)).data ?? { evidence: {} }

    expect(evidence).toMatchObject({
      orderId: "ord_abc12345",
      stripePaymentIntentId: "pi_1",
      disputeStatus: "open",
      ip: "203.0.113.7",
      formData: { email: "buyer@example.test" },
    })
  })

  it("carries the page as it was published, which is the evidence", async () => {
    const { evidence } = (await envelope(await GET(request(), PARAMS))).data ?? { evidence: {} }

    expect(evidence["revision"]).toMatchObject({
      number: 3,
      schema: { as: "published" },
      rendererVersion: "2.0.0",
    })
  })

  it("carries each line of what was bought", async () => {
    const { evidence } = (await envelope(await GET(request(), PARAMS))).data ?? { evidence: {} }

    expect(evidence["items"]).toStrictEqual([
      {
        nodeId: "node_1",
        kind: "product",
        label: "Kiln",
        quantity: 1,
        unitAmount: 10_000,
        amount: 10_000,
      },
    ])
  })

  it("asks about the order in the path, as the caller who asked", async () => {
    await GET(request(), PARAMS)

    expect(assembleDisputeEvidence).toHaveBeenCalledWith({ userId: "user_1" }, "ord_abc12345")
  })
})

describe("how often it may be asked", () => {
  it("counts the request against this endpoint's own scope", async () => {
    /*
     * The scope is the key the counter is kept under. A scope shared with
     * another endpoint would spend one limit on two things, which is the
     * kind of mistake that only shows up as a 429 nobody can explain.
     */
    await GET(request(), PARAMS)

    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "orders.evidence", limit: 120, windowSeconds: 3_600 }),
    )
  })

  it("refuses once the limit is spent", async () => {
    rateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfter: 120 })

    const response = await GET(request(), PARAMS)

    expect(response.status).toBe(429)
    expect(assembleDisputeEvidence).not.toHaveBeenCalled()
  })
})

describe("an order it will not answer for", () => {
  it("is not found when it is not the caller's", async () => {
    /*
     * The same answer as an order that does not exist, which is the answer
     * the service gives: telling them apart would tell a caller which order
     * ids exist.
     */
    assembleDisputeEvidence.mockResolvedValue({ ok: false, reason: "not-found" })

    const response = await GET(request(), PARAMS)

    expect(response.status).toBe(404)
    expect((await envelope(response)).error?.code).toBe("ORDER_NOT_FOUND")
  })

  it("is not found when the path carries no order at all", async () => {
    const response = await GET(request(), { params: Promise.resolve({ orderId: "" }) })

    expect(response.status).toBe(404)
    expect(assembleDisputeEvidence).not.toHaveBeenCalled()
  })

  it("is not found when the path names no order", async () => {
    const response = await GET(request(), { params: Promise.resolve({}) })

    expect(response.status).toBe(404)
    expect(assembleDisputeEvidence).not.toHaveBeenCalled()
  })
})
