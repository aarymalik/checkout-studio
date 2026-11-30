import type * as ApiModule from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Taking a hostname off a project, over HTTP.
 */

const { removeDomain } = vi.hoisted(() => ({ removeDomain: vi.fn() }))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), removeDomain }
})

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) }
})

const { DELETE } = await import("./route")

const PARAMS = { params: Promise.resolve({ domainId: "dom_1" }) }

function request(): Request {
  return new Request("http://localhost/api/domains/dom_1", { method: "DELETE" })
}

beforeEach(() => {
  removeDomain.mockReset()
})

describe("removing one", () => {
  it("says it is gone", async () => {
    removeDomain.mockResolvedValue(true)

    const response = await DELETE(request(), PARAMS)
    const body = (await response.json()) as { data: { removed: boolean } | null }

    expect(response.status).toBe(200)
    expect(body.data?.removed).toBe(true)
  })

  it("asks by the id in the path", async () => {
    removeDomain.mockResolvedValue(true)

    await DELETE(request(), PARAMS)

    expect(removeDomain).toHaveBeenCalledWith({ userId: "user_1" }, "dom_1")
  })

  it("reports one that is not there as absent", async () => {
    /*
     * False covers a row that never existed and one that is somebody
     * else's, because the answer to this caller is the same either way —
     * and telling them apart would confirm the second exists.
     */
    removeDomain.mockResolvedValue(false)

    expect((await DELETE(request(), PARAMS)).status).toBe(404)
  })

  it("reports a domain missing from the path as absent", async () => {
    const response = await DELETE(request(), { params: Promise.resolve({}) })

    expect(response.status).toBe(404)
    expect(removeDomain).not.toHaveBeenCalled()
  })
})
