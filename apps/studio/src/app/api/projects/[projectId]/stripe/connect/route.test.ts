import type * as ApiModule from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of beginning a Connect authorization.
 *
 * Only what is true over HTTP. Whether a project is this merchant's, and
 * what the authorize URL contains, are the service's and are tested there.
 */

const { startConnect } = vi.hoisted(() => ({ startConnect: vi.fn() }))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), startConnect }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit: async () => ({ allowed: true, remaining: 1, retryAfter: 0 }) }
})

vi.mock("../../../../../../env", () => ({
  getEnv: () => ({
    STRIPE_CONNECT_CLIENT_ID: "ca_test123",
    STRIPE_CONNECT_STATE_SECRET: "a-connect-state-secret-of-32-chars-plus",
    APP_URL: "https://studio.example",
  }),
}))

const { POST } = await import("./route")

const PARAMS = { params: Promise.resolve({ projectId: "prj_1" }) }

function post(): Request {
  return new Request("http://localhost/api/projects/prj_1/stripe/connect", { method: "POST" })
}

beforeEach(() => {
  startConnect.mockReset()
  startConnect.mockResolvedValue({ url: "https://connect.stripe.com/oauth/authorize?x=1" })
})

describe("beginning one", () => {
  it("answers with somewhere to send the merchant", async () => {
    const response = await POST(post(), PARAMS)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      data: { url: "https://connect.stripe.com/oauth/authorize?x=1" },
    })
  })

  it("asks as the signed-in merchant, for the project in the path", async () => {
    await POST(post(), PARAMS)

    expect(startConnect).toHaveBeenCalledWith(
      { userId: "user_1", projectId: "prj_1" },
      expect.objectContaining({ clientId: "ca_test123", appUrl: "https://studio.example" }),
    )
  })

  it("does not redirect, because a fetch would follow it invisibly", async () => {
    const response = await POST(post(), PARAMS)

    expect(response.status).toBeLessThan(300)
    expect(response.headers.get("location")).toBeNull()
  })
})

describe("a project this merchant cannot have", () => {
  it("is not found, which is what the service already decided", async () => {
    startConnect.mockResolvedValue(null)

    const response = await POST(post(), PARAMS)

    expect(response.status).toBe(404)
  })

  it("is not found when the path names none", async () => {
    const response = await POST(post(), { params: Promise.resolve({ projectId: "" }) })

    expect(response.status).toBe(404)
    expect(startConnect).not.toHaveBeenCalled()
  })
})
