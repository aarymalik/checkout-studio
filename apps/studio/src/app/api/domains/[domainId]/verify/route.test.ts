import type * as ApiModule from "@checkout-studio/api"
import type { DomainVerification } from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Asking whether the DNS agrees yet, over HTTP.
 *
 * The decision this file exists to hold is the status of "not yet": it is
 * the ordinary answer on a first attempt, and an error status would teach
 * a merchant that the normal path is broken.
 */

const { verifyDomain } = vi.hoisted(() => ({ verifyDomain: vi.fn() }))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), verifyDomain }
})

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) }
})

const { POST } = await import("./route")

const PARAMS = { params: Promise.resolve({ domainId: "dom_1" }) }

function request(): Request {
  return new Request("http://localhost/api/domains/dom_1/verify", { method: "POST" })
}

async function verified(response: Response): Promise<boolean | undefined> {
  const body = (await response.json()) as { data: { verified: boolean } | null }

  return body.data?.verified
}

beforeEach(() => {
  verifyDomain.mockReset()
})

function answers(result: DomainVerification): void {
  verifyDomain.mockResolvedValue(result)
}

describe("checking the record", () => {
  it("says so when the DNS agrees", async () => {
    answers({ ok: true, verified: true })

    const response = await POST(request(), PARAMS)

    expect(response.status).toBe(200)
    expect(await verified(response)).toBe(true)
  })

  it("answers a missing record with success and a no", async () => {
    answers({ ok: true, verified: false })

    const response = await POST(request(), PARAMS)

    // Not a 4xx. Nothing went wrong: the record is not there yet, which is
    // where every merchant starts.
    expect(response.status).toBe(200)
    expect(await verified(response)).toBe(false)
  })

  it("asks by the id in the path", async () => {
    answers({ ok: true, verified: true })

    await POST(request(), PARAMS)

    expect(verifyDomain).toHaveBeenCalledWith({ userId: "user_1" }, "dom_1")
  })

  it("reports a domain that is not there as absent", async () => {
    answers({ ok: false, reason: "not-found" })

    expect((await POST(request(), PARAMS)).status).toBe(404)
  })

  it("reports a domain missing from the path as absent", async () => {
    const response = await POST(request(), { params: Promise.resolve({}) })

    expect(response.status).toBe(404)
    expect(verifyDomain).not.toHaveBeenCalled()
  })
})
