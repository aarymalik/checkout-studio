import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Starting an authorization.
 *
 * One test here matters more than the rest. The state token says which
 * project a connection belongs to and the callback trusts it, so if a
 * merchant could mint a state naming somebody else's project, they could
 * authorize with their own Stripe account and take that merchant's money.
 * The callback cannot catch it; this is where it is caught.
 */

const { findById, set } = vi.hoisted(() => ({ findById: vi.fn(), set: vi.fn() }))

vi.mock("@checkout-studio/database", () => ({
  projectRepository: { findById },
}))

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, set }
})

const { startConnect } = await import("./start")

const OPTIONS = {
  clientId: "ca_test123",
  stateSecret: "a-connect-state-secret-of-32-chars-plus",
  appUrl: "https://studio.example",
}

beforeEach(() => {
  findById.mockReset()
  set.mockReset()
  set.mockResolvedValue(undefined)
  findById.mockResolvedValue({ id: "proj_1" })
})

describe("starting one", () => {
  it("answers with somewhere to send the merchant", async () => {
    const started = await startConnect({ userId: "user_1", projectId: "proj_1" }, OPTIONS)

    const url = new URL(started?.url ?? "")

    expect(url.origin + url.pathname).toBe("https://connect.stripe.com/oauth/authorize")
    expect(url.searchParams.get("client_id")).toBe("ca_test123")
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://studio.example/api/stripe/connect/callback",
    )
  })

  it("mints a state and remembers whose flow it is", async () => {
    const started = await startConnect({ userId: "user_1", projectId: "proj_1" }, OPTIONS)

    expect(new URL(started?.url ?? "").searchParams.get("state")).toMatch(/^[\w-]+\.[0-9a-f]{64}$/)
    expect(set).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ projectId: "proj_1", userId: "user_1" }),
      expect.anything(),
    )
  })

  it("mints a different one each time", async () => {
    const first = await startConnect({ userId: "user_1", projectId: "proj_1" }, OPTIONS)
    const second = await startConnect({ userId: "user_1", projectId: "proj_1" }, OPTIONS)

    expect(first?.url).not.toBe(second?.url)
  })
})

describe("a project that is not this merchant's", () => {
  it("refuses, rather than minting a state that names it", async () => {
    /*
     * The repository is scoped to the owner, so somebody else's project
     * reads as no project. What matters is that nothing is issued: a state
     * naming a project the holder does not own is a Stripe account attached
     * to a stranger's checkouts.
     */
    findById.mockResolvedValue(null)

    const started = await startConnect({ userId: "user_2", projectId: "proj_1" }, OPTIONS)

    expect(started).toBeNull()
    expect(set).not.toHaveBeenCalled()
  })

  it("asks the repository for the project as this user, not as anyone", async () => {
    await startConnect({ userId: "user_1", projectId: "proj_1" }, OPTIONS)

    expect(findById).toHaveBeenCalledWith({ userId: "user_1", projectId: "proj_1" }, "proj_1")
  })
})
