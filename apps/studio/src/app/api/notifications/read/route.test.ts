import type * as ApiModule from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of marking notices read.
 *
 * Only what is true over HTTP: which bodies are refused before anything is
 * written, that the signed-in account is who the ids are marked for, and that
 * the new unread count comes back. Whose notices move is the repository's,
 * where the recipient is in the `WHERE`.
 */

const { markNotificationsRead, rateLimit } = vi.hoisted(() => ({
  markNotificationsRead: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), markNotificationsRead }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

const { POST } = await import("./route")

function request(body: unknown): Request {
  return new Request("http://localhost/api/notifications/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

async function envelope(response: Response) {
  return (await response.json()) as {
    data: { read: number; unread: number } | null
    error: { code: string; message: string } | null
  }
}

beforeEach(() => {
  markNotificationsRead.mockReset()
  markNotificationsRead.mockResolvedValue({ read: 2, unread: 1 })
  rateLimit.mockReset()
  rateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfter: 0 })
})

describe("marking notices read", () => {
  it("answers with how many moved and what is left", async () => {
    const response = await POST(request({ ids: ["ntf_1", "ntf_2"] }))

    expect(response.status).toBe(200)
    expect((await envelope(response)).data).toStrictEqual({ read: 2, unread: 1 })
  })

  it("marks them for the signed-in account", async () => {
    await POST(request({ ids: ["ntf_1", "ntf_2"] }))

    expect(markNotificationsRead).toHaveBeenCalledWith({ userId: "user_1" }, ["ntf_1", "ntf_2"])
  })

  it("carries the new count, so a badge needs no second request", async () => {
    markNotificationsRead.mockResolvedValue({ read: 1, unread: 7 })

    expect((await envelope(await POST(request({ ids: ["ntf_1"] })))).data).toMatchObject({
      unread: 7,
    })
  })

  it("says so when nothing moved because another tab got there first", async () => {
    markNotificationsRead.mockResolvedValue({ read: 0, unread: 0 })

    const response = await POST(request({ ids: ["ntf_1"] }))

    expect(response.status).toBe(200)
    expect((await envelope(response)).data).toStrictEqual({ read: 0, unread: 0 })
  })
})

describe("a body that cannot be acted on", () => {
  it("refuses an empty list", async () => {
    // Marking nothing read is a request nobody means to make.
    const response = await POST(request({ ids: [] }))

    expect(response.status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })

  it("refuses a body with no ids at all", async () => {
    expect((await POST(request({}))).status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })

  it("refuses more than the list it comes from can hold", async () => {
    /*
     * A panel is served fifty notices and can never have more than fifty to
     * mark. The ceiling keeps an unbounded `IN` out of the database.
     */
    const response = await POST(request({ ids: Array.from({ length: 101 }, (_, i) => `ntf_${i}`) }))

    expect(response.status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })

  it("accepts a full panel's worth", async () => {
    const response = await POST(request({ ids: Array.from({ length: 50 }, (_, i) => `ntf_${i}`) }))

    expect(response.status).toBe(200)
  })

  it("refuses an empty id among them", async () => {
    expect((await POST(request({ ids: ["ntf_1", ""] }))).status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })

  it("refuses ids that are not strings", async () => {
    expect((await POST(request({ ids: [1, 2] }))).status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })

  it("refuses a single id sent in place of a list", async () => {
    expect((await POST(request({ ids: "ntf_1" }))).status).toBe(422)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })
})

describe("how often it may be asked", () => {
  it("counts the request against this endpoint's own scope", async () => {
    await POST(request({ ids: ["ntf_1"] }))

    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "notifications.read", limit: 300, windowSeconds: 3_600 }),
    )
  })

  it("refuses once the limit is spent", async () => {
    rateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfter: 60 })

    const response = await POST(request({ ids: ["ntf_1"] }))

    expect(response.status).toBe(429)
    expect(markNotificationsRead).not.toHaveBeenCalled()
  })
})
