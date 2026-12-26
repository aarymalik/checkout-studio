import type * as ApiModule from "@checkout-studio/api"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The HTTP end of what somebody has been told.
 *
 * Only what is true over HTTP: that both the list and the count come back,
 * that the signed-in account is who is asked about, and the limit. What goes
 * in the list is `listNotifications`', tested against a real database there.
 */

const { listNotifications, rateLimit } = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, authenticate: async () => ({ userId: "user_1" }), listNotifications }
})

// The limiter is a real Redis counter over an hour-long window, so running
// this file enough times in an hour would start answering 429.
vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

const { GET } = await import("./route")

const NOTICE = {
  id: "ntf_1",
  kind: "order.disputed",
  entityType: "Order",
  entityId: "ord_1",
  projectId: "prj_1",
  metadata: { reason: "fraudulent" },
  readAt: null,
  createdAt: new Date("2026-12-26T09:00:00.000Z"),
}

function request(): Request {
  return new Request("http://localhost/api/notifications")
}

async function envelope(response: Response) {
  return (await response.json()) as {
    data: { notifications: Record<string, unknown>[]; unread: number } | null
    error: { code: string; message: string } | null
  }
}

beforeEach(() => {
  listNotifications.mockReset()
  listNotifications.mockResolvedValue({ notifications: [NOTICE], unread: 1 })
  rateLimit.mockReset()
  rateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfter: 0 })
})

describe("what somebody has been told", () => {
  it("answers with the notices and the count", async () => {
    const response = await GET(request())

    expect(response.status).toBe(200)
    expect((await envelope(response)).data).toMatchObject({
      notifications: [{ id: "ntf_1", kind: "order.disputed" }],
      unread: 1,
    })
  })

  it("carries the count even when it is past the length of the list", async () => {
    // The badge is the one part of this a merchant sees without opening
    // anything, and the list is capped.
    listNotifications.mockResolvedValue({ notifications: [NOTICE], unread: 51 })

    expect((await envelope(await GET(request()))).data).toMatchObject({ unread: 51 })
  })

  it("carries what a reader needs to show and link to one", async () => {
    const { notifications } = (await envelope(await GET(request()))).data ?? {
      notifications: [],
      unread: 0,
    }

    expect(notifications[0]).toMatchObject({
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
      metadata: { reason: "fraudulent" },
      readAt: null,
    })
  })

  it("asks about the signed-in account", async () => {
    await GET(request())

    expect(listNotifications).toHaveBeenCalledWith({ userId: "user_1" })
  })

  it("answers with an empty list rather than refusing when there is nothing", async () => {
    listNotifications.mockResolvedValue({ notifications: [], unread: 0 })

    const response = await GET(request())

    expect(response.status).toBe(200)
    expect((await envelope(response)).data).toStrictEqual({ notifications: [], unread: 0 })
  })
})

describe("how often it may be asked", () => {
  it("counts the request against this endpoint's own scope", async () => {
    await GET(request())

    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "notifications.list", limit: 600, windowSeconds: 3_600 }),
    )
  })

  it("refuses once the limit is spent", async () => {
    rateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfter: 60 })

    const response = await GET(request())

    expect(response.status).toBe(429)
    expect(listNotifications).not.toHaveBeenCalled()
  })
})
