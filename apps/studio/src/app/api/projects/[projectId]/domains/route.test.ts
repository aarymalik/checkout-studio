import type * as ApiModule from "@checkout-studio/api"
import type { DomainAddition } from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { Errors } from "@checkout-studio/utils"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of a project's custom domains.
 *
 * Only what is true over HTTP. Whether a hostname is one we can serve, and
 * whether a plan allows another, are the service's decisions and are tested
 * against a real database there — so nothing here reaches one.
 */

const { addDomain, listDomains } = vi.hoisted(() => ({
  addDomain: vi.fn(),
  listDomains: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return {
    ...actual,
    authenticate: async () => ({ userId: "user_1" }),
    addDomain,
    listDomains,
  }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429 — the limiter
// working, and nothing these tests ask about.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) }
})

const { GET, POST } = await import("./route")

const PARAMS = { params: Promise.resolve({ projectId: "prj_1" }) }

const STORED = {
  id: "dom_1",
  hostname: "pay.example.com",
  verificationToken: "tok_1",
  verified: false,
  sslStatus: "pending" as const,
  isPrimary: false,
  createdAt: new Date(0),
}

const RECORD = {
  type: "TXT" as const,
  name: "_checkout-studio.pay.example.com",
  value: "checkout-studio-verification=tok_1",
}

function get(): Request {
  return new Request("http://localhost/api/projects/prj_1/domains")
}

function post(body: unknown): Request {
  return new Request("http://localhost/api/projects/prj_1/domains", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function envelope(response: Response) {
  return (await response.json()) as {
    data: Record<string, unknown> | null
    error: {
      code: string
      details?: readonly { path: string; code: string; message: string }[]
    } | null
  }
}

beforeEach(() => {
  addDomain.mockReset()
  listDomains.mockReset()
  listDomains.mockResolvedValue([])
})

function answers(result: DomainAddition): void {
  addDomain.mockResolvedValue(result)
}

describe("listing them", () => {
  it("answers with the project's own", async () => {
    listDomains.mockResolvedValue([STORED])

    const body = await envelope(await GET(get(), PARAMS))

    expect(body.data?.["domains"]).toHaveLength(1)
  })

  it("carries the record each one needs", async () => {
    listDomains.mockResolvedValue([STORED])

    const body = await envelope(await GET(get(), PARAMS))
    const [first] = body.data?.["domains"] as readonly { record: { name: string } }[]

    /*
     * A panel showing a domain that is still waiting has to show the record
     * to create, and the prefixes that make a value ours live in one
     * function — so the list carries what `recordFor` produced rather than
     * leaving a browser to rebuild it from the token.
     */
    expect(first?.record).toMatchObject({
      type: "TXT",
      name: "_checkout-studio.pay.example.com",
      value: "checkout-studio-verification=tok_1",
    })
  })

  it("asks for the project in the path, not whatever the caller owns", async () => {
    await GET(get(), PARAMS)

    expect(listDomains).toHaveBeenCalledWith({ userId: "user_1", projectId: "prj_1" })
  })

  it("reports a project missing from the path as absent", async () => {
    const response = await GET(get(), { params: Promise.resolve({}) })

    expect(response.status).toBe(404)
    expect(listDomains).not.toHaveBeenCalled()
  })
})

describe("adding one", () => {
  it("answers with the record a merchant has to create", async () => {
    answers({ ok: true, domain: STORED, record: RECORD })

    const body = await envelope(await POST(post({ hostname: "pay.example.com" }), PARAMS))

    /*
     * Both halves. A domain with no record to create is a row a merchant
     * can do nothing with, and the token lives in the record rather than
     * anywhere else they could look it up.
     */
    expect(body.data?.["domain"]).toMatchObject({ id: "dom_1" })
    expect(body.data?.["record"]).toMatchObject({ type: "TXT", value: RECORD.value })
  })

  it("hands the hostname over as it was typed", async () => {
    answers({ ok: true, domain: STORED, record: RECORD })

    await POST(post({ hostname: "  PAY.Example.com " }), PARAMS)

    /*
     * Not trimmed or lower-cased here. One parser decides what a hostname
     * we can serve looks like; a route that tidied the string first would
     * be a second opinion about the same question.
     */
    expect(addDomain).toHaveBeenCalledWith(
      { userId: "user_1", projectId: "prj_1" },
      "  PAY.Example.com ",
    )
  })

  it("puts a refusal about the string on the box it was typed into", async () => {
    answers({ ok: false, reason: "invalid", message: "A domain cannot include a path." })

    const response = await POST(post({ hostname: "https://pay.example.com/checkout" }), PARAMS)
    const body = await envelope(response)

    expect(response.status).toBe(422)
    expect(body.error?.details?.[0]).toMatchObject({ path: "hostname", code: "invalid" })
    // The service's own sentence, not one this route invented about it.
    expect(body.error?.details?.[0]?.message).toBe("A domain cannot include a path.")
  })

  it("tells somebody what to do about a name already in use", async () => {
    answers({ ok: false, reason: "taken" })

    const response = await POST(post({ hostname: "pay.example.com" }), PARAMS)
    const body = await envelope(response)

    expect(response.status).toBe(422)
    expect(body.error?.details?.[0]).toMatchObject({ path: "hostname", code: "taken" })
    /*
     * Who has it is not said: it may be somebody else's project, and
     * confirming that would answer a question about another merchant.
     */
    expect(body.error?.details?.[0]?.message).toMatch(/remove it from the other project/u)
    expect(body.error?.details?.[0]?.message).not.toMatch(/user|account|owner/iu)
  })

  it("leaves a plan limit answering as a plan limit", async () => {
    addDomain.mockRejectedValue(
      Errors.resource.quotaExceeded({
        action: "addCustomDomain",
        limit: 0,
        current: 0,
        planId: "free",
      }),
    )

    const response = await POST(post({ hostname: "pay.example.com" }), PARAMS)

    /*
     * 403 and not a 422 about the hostname: there is nothing wrong with
     * what they typed, and the remediation billing attaches is the one
     * worth showing. Rewording it here would lose that.
     */
    expect(response.status).toBe(403)
    expect((await envelope(response)).error?.code).toBe("QUOTA_EXCEEDED")
  })

  it("refuses a request with no hostname before asking anybody", async () => {
    const response = await POST(post({}), PARAMS)

    expect(response.status).toBe(422)
    expect(addDomain).not.toHaveBeenCalled()
  })

  it("reports a project missing from the path as absent", async () => {
    const response = await POST(post({ hostname: "pay.example.com" }), {
      params: Promise.resolve({}),
    })

    expect(response.status).toBe(404)
    expect(addDomain).not.toHaveBeenCalled()
  })
})
