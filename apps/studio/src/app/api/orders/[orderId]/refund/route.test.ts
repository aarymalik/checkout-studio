import type * as ApiModule from "@checkout-studio/api"
import type { RefundOutcome } from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of refunding an order.
 *
 * Only what is true over HTTP and nowhere else: which refusal becomes
 * which status, what a merchant reads, and that a body Stripe would choke
 * on never reaches the service. The decision itself is `refundOrder`'s and
 * is tested against a real database there, so nothing here reaches one.
 */

const { refundOrder } = vi.hoisted(() => ({ refundOrder: vi.fn() }))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), refundOrder }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) }
})

const { POST } = await import("./route")

const PARAMS = { params: Promise.resolve({ orderId: "ord_abc12345" }) }

function request(body: unknown = {}): Request {
  return new Request("http://localhost/api/orders/ord_abc12345/refund", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function envelope(response: Response) {
  return (await response.json()) as {
    data: { refund: { id: string; amount: number; status: string }; marked: boolean } | null
    error: {
      code: string
      message: string
      details?: readonly { path: string; message: string }[]
    } | null
  }
}

function answers(result: RefundOutcome): void {
  refundOrder.mockResolvedValue(result)
}

const MADE: RefundOutcome = {
  ok: true,
  refundId: "re_1",
  amount: 2_500,
  status: "pending",
  marked: true,
}

beforeEach(() => {
  refundOrder.mockReset()
  answers(MADE)
})

describe("a refund that is made", () => {
  it("answers with what Stripe is sending back", async () => {
    const response = await POST(request({ amount: 2_500 }), PARAMS)

    expect(response.status).toBe(200)
    expect((await envelope(response)).data).toStrictEqual({
      refund: { id: "re_1", amount: 2_500, status: "pending" },
      marked: true,
    })
  })

  it("carries Stripe's own status rather than a status of its own", async () => {
    answers({ ...MADE, status: "succeeded" })

    expect((await envelope(await POST(request({ amount: 2_500 }), PARAMS))).data).toMatchObject({
      refund: { status: "succeeded" },
    })
  })

  it("says so when the webhook got there first", async () => {
    answers({ ...MADE, marked: false })

    expect((await envelope(await POST(request({ amount: 2_500 }), PARAMS))).data).toMatchObject({
      marked: false,
    })
  })

  it("passes the amount and reason through", async () => {
    await POST(request({ amount: 2_500, reason: "fraudulent" }), PARAMS)

    expect(refundOrder).toHaveBeenCalledWith(
      { userId: "user_1" },
      { orderId: "ord_abc12345", amount: 2_500, reason: "fraudulent" },
      expect.objectContaining({ secretKey: expect.any(String) as string }),
    )
  })

  it("asks for everything outstanding when the body is empty", async () => {
    await POST(request(), PARAMS)

    // Absent rather than zero, all the way down to Stripe.
    expect(refundOrder).toHaveBeenCalledWith(
      { userId: "user_1" },
      { orderId: "ord_abc12345" },
      expect.anything(),
    )
  })
})

describe("a body that cannot be acted on", () => {
  it("refuses an amount of zero", async () => {
    const response = await POST(request({ amount: 0 }), PARAMS)

    // Stripe reads a zero as a refund of nothing, which nobody means.
    expect(response.status).toBe(422)
    expect(refundOrder).not.toHaveBeenCalled()
  })

  it("refuses a negative amount", async () => {
    expect((await POST(request({ amount: -100 }), PARAMS)).status).toBe(422)
    expect(refundOrder).not.toHaveBeenCalled()
  })

  it("refuses part of a penny", async () => {
    expect((await POST(request({ amount: 25.5 }), PARAMS)).status).toBe(422)
    expect(refundOrder).not.toHaveBeenCalled()
  })

  it("refuses an amount that is not a number", async () => {
    expect((await POST(request({ amount: "2500" }), PARAMS)).status).toBe(422)
    expect(refundOrder).not.toHaveBeenCalled()
  })

  it("refuses a reason Stripe does not have", async () => {
    expect((await POST(request({ reason: "changed their mind" }), PARAMS)).status).toBe(422)
    expect(refundOrder).not.toHaveBeenCalled()
  })
})

describe("a refund that is refused", () => {
  it("is a 404 when the order is not this merchant's", async () => {
    answers({ ok: false, reason: "not-found" })

    const response = await POST(request({ amount: 2_500 }), PARAMS)

    expect(response.status).toBe(404)
    expect((await envelope(response)).error?.code).toBe("ORDER_NOT_FOUND")
  })

  it("names the amount field when too much was asked for", async () => {
    answers({ ok: false, reason: "too-much", outstanding: 2_500 })

    const response = await POST(request({ amount: 9_000 }), PARAMS)

    expect(response.status).toBe(422)
    expect((await envelope(response)).error?.details?.[0]).toMatchObject({
      path: "amount",
      message: "Only 2500 is left to refund on this order.",
    })
  })

  it("says nothing is left rather than nothing at all", async () => {
    answers({ ok: false, reason: "too-much", outstanding: 0 })

    const response = await POST(request(), PARAMS)

    expect((await envelope(response)).error?.details?.[0]?.message).toBe(
      "Only 0 is left to refund on this order.",
    )
  })

  it("passes Stripe's own sentence on when Stripe says no", async () => {
    answers({
      ok: false,
      reason: "refused",
      status: 400,
      message: "Charge ch_1 has already been refunded.",
    })

    const response = await POST(request({ amount: 2_500 }), PARAMS)

    expect(response.status).toBe(422)

    const { error } = await envelope(response)

    expect(error?.code).toBe("REFUND_REFUSED")
    expect(error?.message).toBe("Charge ch_1 has already been refunded.")
  })

  it("is a 502 when Stripe itself was the problem", async () => {
    answers({ ok: false, reason: "refused", status: 503, message: "Stripe is down." })

    const response = await POST(request({ amount: 2_500 }), PARAMS)

    // Nobody's fault and worth trying again, so not the merchant's 422.
    expect(response.status).toBe(502)
    expect((await envelope(response)).error?.message).toBe(
      "Stripe could not be reached to make that refund.",
    )
  })

  it("counts a bare 500 as Stripe's problem and not the merchant's", async () => {
    // The boundary itself: 500 is the first status that is nobody's fault.
    answers({ ok: false, reason: "refused", status: 500, message: "Something went wrong." })

    expect((await POST(request({ amount: 2_500 }), PARAMS)).status).toBe(502)
  })
})
