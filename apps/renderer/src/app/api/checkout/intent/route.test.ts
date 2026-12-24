import type * as ApiModule from "@checkout-studio/api"
import { createDocument } from "@checkout-studio/schema"
import type { CheckoutSchema, Node } from "@checkout-studio/schema"
import type * as CacheModule from "@checkout-studio/cache"
import type * as ObservabilityModule from "@checkout-studio/observability"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Turning a quote into something a customer can pay.
 *
 * The whole payment path runs in one request, so most of these are about
 * order: that a drifted quote never takes a coupon redemption, that nobody
 * is charged before the price is checked, and that a merchant who cannot
 * take money is found out before Stripe is asked.
 */

const SECRET = "a-signing-secret-of-at-least-32-chars"

const {
  rateLimit,
  resolveRevisionToPrice,
  findSession,
  recordIntent,
  recordFields,
  findConnection,
  findForQuote,
  hold,
  recomputeQuote,
  createIntent,
  error,
  info,
  warn,
} = vi.hoisted(() => ({
  rateLimit: vi.fn(),
  resolveRevisionToPrice: vi.fn(),
  findSession: vi.fn(),
  recordIntent: vi.fn(),
  recordFields: vi.fn(),
  findConnection: vi.fn(),
  findForQuote: vi.fn(),
  hold: vi.fn(),
  recomputeQuote: vi.fn(),
  createIntent: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

vi.mock("@checkout-studio/database", () => ({
  checkoutSessionRepository: { find: findSession, recordIntent, recordFields },
  couponRepository: { findForQuote, hold },
  stripeConnectionRepository: { findForCheckout: findConnection },
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, recomputeQuote, createIntent }
})

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, error, info, warn } }
})

vi.mock("../../../../published", () => ({ resolveRevisionToPrice }))

vi.mock("../../../../env", () => ({
  getEnv: () => ({ QUOTE_SIGNING_SECRET: SECRET, STRIPE_SECRET_KEY: "sk_test_platform" }),
}))

const { POST } = await import("./route")

const QUOTE = { quoteId: "qt_1", total: 10_000, currency: "GBP", signature: "sig" }

/**
 * A checkout that asks the customer for something.
 *
 * Built rather than stubbed, and `checkSubmission` is not mocked, so these
 * run the forms plugin's real rules over a real document — which is the
 * point: the route's job is to apply the page's own rules rather than a
 * second set of its own.
 */
function documentAsking(
  fields: readonly { id: string; props: Record<string, unknown> }[],
): CheckoutSchema {
  const base = createDocument({
    projectId: "prj_t",
    pageId: "pag_t",
    themeId: "theme_default",
    random: () => 0.5,
  })
  const root = base.nodes[base.root] as Node
  const nodes: Record<string, Node> = { ...base.nodes }

  for (const field of fields) {
    nodes[field.id] = {
      id: field.id,
      type: "core.input",
      parentId: base.root,
      children: [],
      props: field.props,
      styles: {},
      visibility: { hidden: false },
      animations: [],
      metadata: {},
    } as unknown as Node
  }

  return {
    ...base,
    nodes: { ...nodes, [base.root]: { ...root, children: fields.map((field) => field.id) } },
  }
}

const ASKS_FOR_EMAIL = documentAsking([
  { id: "a", props: { name: "email", kind: "email", label: "Email", required: true } },
  { id: "b", props: { name: "note", label: "Note" } },
])

function asking(document: CheckoutSchema): void {
  resolveRevisionToPrice.mockResolvedValue({
    document,
    revisionId: "rev_1",
    projectId: "proj_1",
    pageId: "page_1",
    degraded: false,
  })
}

async function errorsOf(response: Response): Promise<Record<string, string>> {
  const body = (await response.json()) as { errors?: Record<string, string> }

  return body.errors ?? {}
}

const BODY = {
  pageId: "page_1",
  sessionId: "cs_1",
  quote: QUOTE,
  selections: { items: [{ nodeId: "p1", quantity: 1 }], bumps: [] },
}

function ask(body: unknown): Request {
  return new Request("https://shop.example/api/checkout/intent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.4" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

async function problemOf(response: Response): Promise<string> {
  const body = (await response.json()) as { problem?: { code?: string } }

  return body.problem?.code ?? ""
}

beforeEach(() => {
  vi.clearAllMocks()
  rateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 })
  /*
   * A real document, not a stand-in. It used to be `{ settings: {} }`,
   * which is not a CheckoutSchema and only passed because nothing walked
   * it; the field check walks it.
   */
  asking(documentAsking([]))
  findSession.mockResolvedValue({ id: "cs_1", pageId: "page_1", revisionId: "rev_1" })
  findConnection.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: true })
  findForQuote.mockResolvedValue(null)
  hold.mockResolvedValue({ id: "red_1", heldUntil: new Date() })
  recomputeQuote.mockReturnValue({ ok: true, quote: QUOTE })
  recordIntent.mockResolvedValue(undefined)
  recordFields.mockResolvedValue(undefined)
  createIntent.mockResolvedValue({
    ok: true,
    value: { id: "pi_1", clientSecret: "pi_1_secret", status: "requires_payment_method" },
  })
})

describe("a payment that can start", () => {
  it("records the intent against the session, with the price it was quoted", async () => {
    /*
     * The only copy a webhook will ever find. It arrives with Stripe's
     * figures and none of ours, so this is what its amount is checked
     * against and what the order's lines are built from.
     */
    await POST(ask(BODY))

    expect(recordIntent).toHaveBeenCalledWith("cs_1", "pi_1", QUOTE)
  })

  it("records the quote that was recomputed, not the one presented", async () => {
    const priced = { ...QUOTE, total: 9_000 }
    recomputeQuote.mockReturnValue({ ok: true, quote: priced })

    await POST(ask(BODY))

    expect(recordIntent).toHaveBeenCalledWith("cs_1", "pi_1", priced)
  })

  it("answers with the client secret and nothing else", async () => {
    const response = await POST(ask(BODY))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toStrictEqual({ clientSecret: "pi_1_secret" })
  })

  it("creates it on the merchant's account for the recomputed quote", async () => {
    await POST(ask(BODY))

    expect(createIntent).toHaveBeenCalledWith(
      expect.objectContaining({ account: "acct_1", quote: QUOTE, revisionId: "rev_1" }),
      "sk_test_platform",
    )
  })

  it("checks the quote against the session it was signed for", async () => {
    await POST(ask(BODY))

    expect(recomputeQuote).toHaveBeenCalledWith(
      expect.objectContaining({ identity: { sessionId: "cs_1", revisionId: "rev_1" } }),
    )
  })
})

describe("a request that is not one", () => {
  it.each([
    ["no page", { ...BODY, pageId: "" }],
    ["no session", { ...BODY, sessionId: "" }],
    ["no quote", { ...BODY, quote: "nonsense" }],
    ["no selections", { ...BODY, selections: null }],
  ])("refuses one with %s", async (_label, body) => {
    expect((await POST(ask(body))).status).toBe(400)
  })

  it("refuses something that is not JSON", async () => {
    expect((await POST(ask("not json"))).status).toBe(400)
  })

  it("reaches nothing for one", async () => {
    await POST(ask({ pageId: "" }))

    expect(resolveRevisionToPrice).not.toHaveBeenCalled()
    expect(createIntent).not.toHaveBeenCalled()
  })
})

describe("a checkout that cannot take money", () => {
  it("refuses when the merchant never connected", async () => {
    findConnection.mockResolvedValue(null)

    const response = await POST(ask(BODY))

    expect(await problemOf(response)).toBe("unavailable")
    expect(createIntent).not.toHaveBeenCalled()
  })

  it("refuses when the merchant connected but cannot charge yet", async () => {
    /*
     * A merchant who stopped halfway through onboarding. Asking Stripe
     * would get the same answer more slowly, phrased as their problem.
     */
    findConnection.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: false })

    expect(await problemOf(await POST(ask(BODY)))).toBe("unavailable")
    expect(createIntent).not.toHaveBeenCalled()
  })

  it("refuses when the basket's session has gone", async () => {
    // A new session could not verify the quote, so there is nothing to do
    // but ask the browser to start again.
    findSession.mockResolvedValue(null)

    expect(await problemOf(await POST(ask(BODY)))).toBe("session")
    expect(findConnection).not.toHaveBeenCalled()
  })

  it("is not found for a page that is gone", async () => {
    resolveRevisionToPrice.mockResolvedValue(null)

    expect((await POST(ask(BODY))).status).toBe(404)
  })
})

describe("a quote that will not do", () => {
  it.each([
    ["signature", "signature"],
    ["expired", "expired"],
    ["drift", "drift"],
    ["unpriceable", "unpriceable"],
  ])("refuses a %s, in words a customer can read", async (reason, code) => {
    recomputeQuote.mockReturnValue({ ok: false, reason, detail: null })

    const response = await POST(ask(BODY))
    const body = (await response.json()) as { problem: { code: string; message: string } }

    expect(body.problem.code).toBe(code)
    expect(body.problem.message.length).toBeGreaterThan(0)
  })

  it("never charges for one", async () => {
    recomputeQuote.mockReturnValue({ ok: false, reason: "drift", detail: null })

    await POST(ask(BODY))

    expect(createIntent).not.toHaveBeenCalled()
  })

  it("never takes a coupon redemption for one", async () => {
    /*
     * The reason the hold sits after the recomputation. A drifted quote
     * that spent a redemption on its way to being refused would use up a
     * limited coupon on a sale that never happened.
     */
    findForQuote.mockResolvedValue({ coupon: { id: "cpn_1" }, redemptions: 0 })
    recomputeQuote.mockReturnValue({ ok: false, reason: "drift", detail: null })

    await POST(ask({ ...BODY, selections: { ...BODY.selections, couponCode: "SAVE10" } }))

    expect(hold).not.toHaveBeenCalled()
  })

  it("treats an altered quote as worth an error, and a stale one as not", async () => {
    recomputeQuote.mockReturnValue({ ok: false, reason: "signature", detail: null })
    await POST(ask(BODY))
    expect(error).toHaveBeenCalledWith(
      "checkout.intent.refused",
      expect.objectContaining({ reason: "signature" }),
    )

    vi.clearAllMocks()
    rateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 })
    resolveRevisionToPrice.mockResolvedValue({
      document: { settings: {} },
      revisionId: "rev_1",
      projectId: "proj_1",
      pageId: "page_1",
      degraded: false,
    })
    findSession.mockResolvedValue({ id: "cs_1" })
    findConnection.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: true })
    findForQuote.mockResolvedValue(null)
    recomputeQuote.mockReturnValue({ ok: false, reason: "expired", detail: null })

    await POST(ask(BODY))
    expect(error).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalled()
  })
})

describe("the coupon", () => {
  const WITH_COUPON = { ...BODY, selections: { ...BODY.selections, couponCode: "SAVE10" } }

  it("is not looked up when nobody typed one", async () => {
    await POST(ask(BODY))

    expect(findForQuote).not.toHaveBeenCalled()
    expect(hold).not.toHaveBeenCalled()
  })

  it("is held after the quote is checked and before the charge", async () => {
    findForQuote.mockResolvedValue({ coupon: { id: "cpn_1" }, redemptions: 0 })
    const order: string[] = []
    recomputeQuote.mockImplementation(() => {
      order.push("recompute")

      return { ok: true, quote: QUOTE }
    })
    hold.mockImplementation(() => {
      order.push("hold")

      return Promise.resolve({ id: "red_1", heldUntil: new Date() })
    })
    createIntent.mockImplementation(() => {
      order.push("intent")

      return Promise.resolve({
        ok: true,
        value: { id: "pi_1", clientSecret: "s", status: "x" },
      })
    })

    await POST(ask(WITH_COUPON))

    expect(order).toStrictEqual(["recompute", "hold", "intent"])
  })

  it("is held against this attempt, so a retry does not take a second", async () => {
    findForQuote.mockResolvedValue({ coupon: { id: "cpn_1" }, redemptions: 0 })

    await POST(ask(WITH_COUPON))

    expect(hold).toHaveBeenCalledWith(
      expect.objectContaining({ couponId: "cpn_1", checkoutSessionId: "cs_1" }),
    )
  })

  it("refuses rather than charging when the last one has just gone", async () => {
    findForQuote.mockResolvedValue({ coupon: { id: "cpn_1" }, redemptions: 0 })
    hold.mockResolvedValue(null)

    expect(await problemOf(await POST(ask(WITH_COUPON)))).toBe("coupon")
    expect(createIntent).not.toHaveBeenCalled()
  })
})

describe("when Stripe will not start it", () => {
  it("says so without repeating Stripe's words", async () => {
    createIntent.mockResolvedValue({
      ok: false,
      status: 402,
      code: "card_declined",
      message: "Your card was declined.",
    })

    const response = await POST(ask(BODY))
    const body = (await response.json()) as { problem: { code: string; message: string } }

    /*
     * Asserted as our own wording rather than as the absence of Stripe's
     * code. The thing that would leak is the *message* — "Your card was
     * declined." — which contains the code nowhere, so looking for the
     * code finds nothing and passes while the sentence is right there.
     */
    expect(body.problem.code).toBe("stripe")
    expect(body.problem.message).toBe("We could not start your payment. Please try again.")
    expect(body.problem.message).not.toContain("declined")
    expect(error).toHaveBeenCalledWith(
      "checkout.intent.create_failed",
      expect.objectContaining({ code: "card_declined" }),
    )
  })
})

describe("how often it may be asked", () => {
  it("turns away a caller over the limit before anything is read", async () => {
    rateLimit.mockResolvedValue({ allowed: false, retryAfter: 30 })

    const response = await POST(ask(BODY))

    expect(response.status).toBe(429)
    expect(resolveRevisionToPrice).not.toHaveBeenCalled()
  })
})

describe("the fields a customer filled in", () => {
  it("records them against the session", async () => {
    asking(ASKS_FOR_EMAIL)

    await POST(ask({ ...BODY, fields: { email: "buyer@example.com", note: "Leave at the door" } }))

    expect(recordFields).toHaveBeenCalledWith("cs_1", {
      email: "buyer@example.com",
      note: "Leave at the door",
    })
  })

  it("records what the document asked for, not what the browser sent", async () => {
    // A stale tab submitting a field the merchant has since removed is an
    // ordinary thing. Dropped rather than refused, and never stored.
    asking(ASKS_FOR_EMAIL)

    await POST(ask({ ...BODY, fields: { email: "buyer@example.com", gone: "x", note: "" } }))

    expect(recordFields).toHaveBeenCalledWith("cs_1", { email: "buyer@example.com", note: "" })
  })

  it("records them before Stripe is asked for a payment", async () => {
    /*
     * A crash between the two would otherwise lose the evidence for a
     * payment that did happen, and § Disputes needs it years later.
     */
    asking(ASKS_FOR_EMAIL)
    const order: string[] = []
    recordFields.mockImplementation(async () => {
      order.push("fields")
    })
    createIntent.mockImplementation(async () => {
      order.push("stripe")

      return {
        ok: true,
        value: { id: "pi_1", clientSecret: "s", status: "requires_payment_method" },
      }
    })

    await POST(ask({ ...BODY, fields: { email: "buyer@example.com" } }))

    expect(order).toEqual(["fields", "stripe"])
  })

  it("needs none from a checkout that asks for none", async () => {
    await POST(ask(BODY))

    expect(recordFields).toHaveBeenCalledWith("cs_1", {})
    expect(createIntent).toHaveBeenCalled()
  })
})

describe("a checkout that was not filled in", () => {
  beforeEach(() => {
    asking(ASKS_FOR_EMAIL)
  })

  it("refuses, naming the field and what is wrong with it", async () => {
    const response = await POST(ask({ ...BODY, fields: { note: "Leave at the door" } }))

    expect(response.status).toBe(422)
    expect(Object.keys(await errorsOf(response))).toEqual(["email"])
  })

  it("refuses one whose answer is not what the field asked for", async () => {
    const response = await POST(ask({ ...BODY, fields: { email: "not-an-email" } }))

    expect(response.status).toBe(422)
    expect(Object.keys(await errorsOf(response))).toEqual(["email"])
  })

  it("refuses a request that sent no fields at all", async () => {
    // Absent is not malformed, so it is checked rather than rejected — and a
    // document that asks for an email is what refuses it.
    const response = await POST(ask(BODY))

    expect(response.status).toBe(422)
    expect(Object.keys(await errorsOf(response))).toEqual(["email"])
  })

  it("never charges for one", async () => {
    await POST(ask({ ...BODY, fields: {} }))

    expect(createIntent).not.toHaveBeenCalled()
  })

  it("never takes a coupon redemption for one", async () => {
    // Before the hold, so a refusal leaves nothing standing for half an hour.
    findForQuote.mockResolvedValue({ coupon: { id: "cpn_1" } })

    await POST(ask({ ...BODY, selections: { ...BODY.selections, couponCode: "TENOFF" } }))

    expect(hold).not.toHaveBeenCalled()
  })

  it("stores nothing", async () => {
    await POST(ask({ ...BODY, fields: {} }))

    expect(recordFields).not.toHaveBeenCalled()
  })

  it("logs which fields were wrong and never what was typed", async () => {
    // docs/security.md: field content is not logged. An address in a log
    // line would outlive the retention the financial record gives it.
    await POST(ask({ ...BODY, fields: { email: "not-an-email", note: "Leave at the door" } }))

    expect(info).toHaveBeenCalledWith("checkout.intent.fields_refused", {
      sessionId: "cs_1",
      fields: ["email"],
    })
    expect(JSON.stringify(info.mock.calls)).not.toContain("Leave at the door")
    expect(JSON.stringify(info.mock.calls)).not.toContain("not-an-email")
  })

  it("refuses fields that are not an object at all", async () => {
    const response = await POST(ask({ ...BODY, fields: ["email"] }))

    expect(response.status).toBe(400)
    expect(createIntent).not.toHaveBeenCalled()
  })
})
