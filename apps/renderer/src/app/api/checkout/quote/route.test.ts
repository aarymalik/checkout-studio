import type * as CacheModule from "@checkout-studio/cache"
import { verifyQuote } from "@checkout-studio/api"
import type { CheckoutSchema } from "@checkout-studio/schema"
import type { Quote } from "@checkout-studio/types"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The first thing in Phase 13 a customer can reach.
 *
 * The pricing itself is tested exhaustively in packages/api against plain
 * objects. What is left to this one is everything around it: that the
 * request cannot choose a price, cannot choose a revision, cannot learn
 * which pages exist, and that a session is issued once and then reused.
 */

import { metricsSink } from "@checkout-studio/observability"
import type { MetricLabels } from "@checkout-studio/observability"

const SECRET = "a-signing-secret-of-at-least-32-chars"

/**
 * The real metrics client and sink. The label set is enforced by the client's
 * own types, so a mock would leave these passing against labels it rejects.
 */
function samplesNamed(name: string): { value: number; labels: MetricLabels }[] {
  return metricsSink
    .samples()
    .filter((sample) => sample.name === name)
    .map((sample) => ({ value: sample.value, labels: sample.labels }))
}

const { rateLimit, resolveRevisionToPrice, find, open, recordQuote, findForQuote } = vi.hoisted(
  () => ({
    rateLimit: vi.fn(),
    resolveRevisionToPrice: vi.fn(),
    find: vi.fn(),
    open: vi.fn(),
    recordQuote: vi.fn(),
    findForQuote: vi.fn(),
  }),
)

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

vi.mock("@checkout-studio/database", () => ({
  checkoutSessionRepository: { find, open, recordQuote },
  couponRepository: { findForQuote },
}))

vi.mock("../../../../published", () => ({ resolveRevisionToPrice }))

vi.mock("../../../../env", () => ({ getEnv: () => ({ QUOTE_SIGNING_SECRET: SECRET }) }))

const { POST } = await import("./route")

function schemaOf(price = 10_000): CheckoutSchema {
  const node = (id: string, type: string, props: Record<string, unknown>) => ({
    id,
    type,
    parentId: "root",
    children: [],
    props,
    styles: {},
    visibility: { hidden: false },
    animations: [],
    metadata: { locked: false },
  })

  return {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: { currency: "GBP" },
    variables: {},
    root: "root",
    nodes: {
      root: node("root", "core.section", {}),
      p1: node("p1", "checkout.product-card", { title: "A product", price }),
    },
  } as unknown as CheckoutSchema
}

function ask(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://shop.example/api/checkout/quote", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.4", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

const CART = { pageId: "page_1", selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] } }

beforeEach(() => {
  vi.clearAllMocks()
  metricsSink.clear()
  rateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 })
  resolveRevisionToPrice.mockResolvedValue({
    document: schemaOf(),
    revisionId: "rev_1",
    projectId: "proj_1",
    pageId: "page_1",
    degraded: false,
    theme: {},
    title: "Checkout",
  })
  find.mockResolvedValue(null)
  open.mockResolvedValue({
    id: "cs_1",
    pageId: "page_1",
    revisionId: "rev_1",
    latestQuoteId: null,
    expiresAt: new Date(),
  })
  recordQuote.mockResolvedValue(undefined)
  findForQuote.mockResolvedValue(null)
})

describe("a request that is not one", () => {
  it("refuses something that is not JSON", async () => {
    expect((await POST(ask("not json"))).status).toBe(400)
  })

  it("refuses one with no page or no selections", async () => {
    expect((await POST(ask({ selections: CART.selections }))).status).toBe(400)
    expect((await POST(ask({ pageId: "page_1" }))).status).toBe(400)
    expect((await POST(ask({ pageId: "page_1", selections: { items: [] } }))).status).toBe(400)
  })

  it("never reaches the database for one", async () => {
    await POST(ask({ pageId: "" }))

    expect(resolveRevisionToPrice).not.toHaveBeenCalled()
  })
})

describe("how often it may be asked", () => {
  it("turns away a caller over the limit, and says when to come back", async () => {
    rateLimit.mockResolvedValue({ allowed: false, retryAfter: 30 })

    const response = await POST(ask(CART))

    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("30")
    expect(resolveRevisionToPrice).not.toHaveBeenCalled()
  })

  it("counts against the address the edge saw, not the whole chain", async () => {
    await POST(ask(CART, { "x-forwarded-for": "203.0.113.4, 10.0.0.1, 10.0.0.2" }))

    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "checkout.quote", subject: "203.0.113.4" }),
    )
  })
})

describe("a page that cannot be priced", () => {
  it("gives the same answer whether it is missing, unpublished or broken", async () => {
    resolveRevisionToPrice.mockResolvedValue(null)

    const response = await POST(ask(CART))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toStrictEqual({
      error: "This checkout is no longer available.",
    })
  })
})

describe("pricing a cart", () => {
  it("answers with a signed quote and the session it belongs to", async () => {
    const response = await POST(ask(CART))
    const body = (await response.json()) as {
      quote: { total: number; signature: string }
      sessionId: string
    }

    expect(response.status).toBe(200)
    expect(body.quote.total).toBe(10_000)
    expect(body.sessionId).toBe("cs_1")
    expect(body.quote.signature).toMatch(/^[0-9a-f]{64}$/)
  })

  it("prices from the revision, not from anything the request said it costs", async () => {
    const response = await POST(
      ask({
        pageId: "page_1",
        selections: {
          items: [{ nodeId: "p1", quantity: 1, unitAmount: 1, price: 1 }],
          bumps: [],
          subtotal: 1,
          total: 1,
        },
      }),
    )

    const body = (await response.json()) as { quote: { total: number } }

    expect(body.quote.total).toBe(10_000)
  })

  it("ignores a revision the request names, and walks the chain itself", async () => {
    await POST(ask({ ...CART, revisionId: "rev_from_before_the_price_rise" }))

    expect(resolveRevisionToPrice).toHaveBeenCalledWith("page_1")
    expect(resolveRevisionToPrice).toHaveBeenCalledTimes(1)
  })

  it("remembers the quote against the session, for intent creation to check", async () => {
    const response = await POST(ask(CART))
    const body = (await response.json()) as { quote: { quoteId: string } }

    expect(recordQuote).toHaveBeenCalledWith("cs_1", body.quote.quoteId)
  })

  it("refuses a cart naming something the revision does not hold", async () => {
    const response = await POST(
      ask({
        pageId: "page_1",
        selections: { items: [{ nodeId: "ghost", quantity: 1 }], bumps: [] },
      }),
    )

    expect(response.status).toBe(409)
    const body = (await response.json()) as { problem: { code: string; message: string } }
    expect(body.problem.code).toBe("unavailable")
    expect(body.problem.message).not.toContain("ghost")
  })
})

describe("the session", () => {
  it("opens one for a browser that arrived without", async () => {
    await POST(ask(CART))

    expect(find).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "page_1", revisionId: "rev_1", ip: "203.0.113.4" }),
    )
  })

  it("keeps what a dispute would need", async () => {
    await POST(ask(CART, { "user-agent": "Mozilla/5.0" }))

    expect(open).toHaveBeenCalledWith(expect.objectContaining({ userAgent: "Mozilla/5.0" }))
  })

  it("reuses one the browser sent back", async () => {
    find.mockResolvedValue({
      id: "cs_existing",
      pageId: "page_1",
      revisionId: "rev_1",
      latestQuoteId: "qt_0",
      expiresAt: new Date(),
    })

    const response = await POST(ask({ ...CART, sessionId: "cs_existing" }))
    const body = (await response.json()) as { sessionId: string }

    expect(body.sessionId).toBe("cs_existing")
    expect(open).not.toHaveBeenCalled()
  })

  it("opens a fresh one when the id does not resolve, rather than refusing", async () => {
    find.mockResolvedValue(null)

    const response = await POST(ask({ ...CART, sessionId: "cs_from_yesterday" }))
    const body = (await response.json()) as { sessionId: string }

    expect(find).toHaveBeenCalled()
    expect(body.sessionId).toBe("cs_1")
  })

  it("signs the quote against the session and revision it was issued for", async () => {
    /*
     * Verified rather than compared. Two quotes differ in their ids anyway,
     * so a test that only showed two signatures differing would pass with
     * the session left out of the signing altogether.
     */
    const response = await POST(ask(CART))
    const body = (await response.json()) as { quote: Quote; sessionId: string }

    expect(
      verifyQuote(body.quote, { sessionId: body.sessionId, revisionId: "rev_1" }, SECRET),
    ).toBe(true)
    expect(
      verifyQuote(body.quote, { sessionId: "cs_someone_else", revisionId: "rev_1" }, SECRET),
    ).toBe(false)
    expect(
      verifyQuote(body.quote, { sessionId: body.sessionId, revisionId: "rev_older" }, SECRET),
    ).toBe(false)
  })
})

describe("coupons", () => {
  it("does not go looking when nobody typed one", async () => {
    await POST(ask(CART))

    expect(findForQuote).not.toHaveBeenCalled()
  })

  it("does not go looking for a code that is only spaces", async () => {
    await POST(ask({ ...CART, selections: { ...CART.selections, couponCode: "   " } }))

    expect(findForQuote).not.toHaveBeenCalled()
  })

  it("looks one up against the project, which the request does not name", async () => {
    await POST(ask({ ...CART, selections: { ...CART.selections, couponCode: "SAVE10" } }))

    expect(findForQuote).toHaveBeenCalledWith("proj_1", "SAVE10", expect.any(Date))
  })

  it("answers a refused code with words about the code, and not as a failure", async () => {
    const response = await POST(
      ask({ ...CART, selections: { ...CART.selections, couponCode: "NOPE" } }),
    )

    expect(response.status).toBe(200)
    const body = (await response.json()) as { problem: { code: string; couponCode: string } }
    expect(body.problem.code).toBe("coupon-rejected")
    expect(body.problem.couponCode).toBe("NOPE")
  })

  it("discounts the cart when the code is good", async () => {
    findForQuote.mockResolvedValue({
      redemptions: 0,
      coupon: {
        id: "cpn_1",
        code: "SAVE10",
        type: "percent",
        value: 1000,
        currency: null,
        minimumAmount: null,
        appliesToNodeIds: [],
        startsAt: null,
        endsAt: null,
        maxRedemptions: null,
        active: true,
      },
    })

    const response = await POST(
      ask({ ...CART, selections: { ...CART.selections, couponCode: "SAVE10" } }),
    )
    const body = (await response.json()) as { quote: { discount: number; total: number } }

    expect(body.quote.discount).toBe(1000)
    expect(body.quote.total).toBe(9000)
  })
})

/**
 * The start of the funnel, as far as the server sees one.
 *
 * docs/observability.md § Checkout & Payments separates a view from a start.
 * This endpoint is the start: a browser only reaches it once somebody has a
 * cart to price. The view is a render and never touches the server.
 */
describe("what a priced cart is counted as", () => {
  it("counts a started checkout when a session is opened", async () => {
    await POST(ask(CART))

    expect(samplesNamed("checkout_start_total")).toStrictEqual([{ value: 1, labels: {} }])
  })

  /*
   * A customer who changes quantity four times re-prices four times against
   * the one session. Counting those would make the conversion rate a function
   * of how indecisive people are.
   */
  it("counts nothing when the browser brought a session back", async () => {
    find.mockResolvedValue({
      id: "cs_existing",
      pageId: "page_1",
      revisionId: "rev_1",
      latestQuoteId: "qt_0",
      expiresAt: new Date(),
    })

    await POST(ask({ ...CART, sessionId: "cs_existing" }))

    expect(samplesNamed("checkout_start_total")).toStrictEqual([])
  })

  it("counts one start across several quotes for the same cart", async () => {
    await POST(ask(CART))

    find.mockResolvedValue({
      id: "cs_1",
      pageId: "page_1",
      revisionId: "rev_1",
      latestQuoteId: "qt_1",
      expiresAt: new Date(),
    })

    await POST(ask({ ...CART, sessionId: "cs_1" }))
    await POST(ask({ ...CART, sessionId: "cs_1" }))

    expect(samplesNamed("checkout_start_total")).toHaveLength(1)
  })

  /*
   * An id that no longer resolves opens a fresh session, and that is a fresh
   * start: the customer is beginning again rather than continuing.
   */
  it("counts a start when a stale session id opened a new one", async () => {
    find.mockResolvedValue(null)

    await POST(ask({ ...CART, sessionId: "cs_expired" }))

    expect(samplesNamed("checkout_start_total")).toHaveLength(1)
  })

  it("never labels a sample with an id", async () => {
    await POST(ask(CART))

    for (const sample of metricsSink.samples()) {
      expect(JSON.stringify(sample.labels)).not.toContain("cs_1")
      expect(JSON.stringify(sample.labels)).not.toContain("page_1")
    }
  })
})
