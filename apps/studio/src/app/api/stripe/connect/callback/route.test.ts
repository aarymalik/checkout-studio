import type * as ApiModule from "@checkout-studio/api"
import type * as ObservabilityModule from "@checkout-studio/observability"
import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Where Stripe sends a merchant back.
 *
 * Two things matter here and nothing else does. The browser is sent
 * somewhere rather than shown JSON, and what it is told never says which of
 * our checks failed — whether a state was unknown, spent, expired or wrongly
 * signed are four facts somebody probing this would like, and they are one
 * word here.
 */

const { completeConnect, rateLimit } = vi.hoisted(() => ({
  completeConnect: vi.fn(),
  rateLimit: vi.fn(),
}))
const { warn, info } = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn() }))

vi.mock("@checkout-studio/api", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()

  return { ...actual, completeConnect }
})

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, rateLimit }
})

vi.mock("@checkout-studio/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof ObservabilityModule>()

  return { ...actual, logger: { ...actual.logger, warn, info, error: vi.fn() } }
})

const { GET } = await import("./route")

function callback(query: string): Request {
  return new Request(`http://localhost/api/stripe/connect/callback?${query}`, {
    headers: { "x-forwarded-for": "203.0.113.4" },
  })
}

/** Where a response sends the browser. */
function destination(response: Response): URL {
  return new URL(response.headers.get("location") ?? "")
}

beforeEach(() => {
  completeConnect.mockReset()
  rateLimit.mockReset()
  rateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfter: 0 })
  warn.mockReset()
  info.mockReset()
  completeConnect.mockResolvedValue({ ok: true, projectId: "prj_1", chargesEnabled: true })
})

describe("a merchant who connected", () => {
  it("sends them to the dashboard rather than answering with JSON", async () => {
    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(response.status).toBe(303)
    expect(destination(response).pathname).toBe("/dashboard")
  })

  it("says which project, so the page can say what happened to it", async () => {
    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(destination(response).searchParams.get("stripe")).toBe("connected")
    expect(destination(response).searchParams.get("project")).toBe("prj_1")
  })

  it("passes the code and state through as Stripe sent them", async () => {
    await GET(callback("code=ac_1&state=nonce.sig"))

    expect(completeConnect).toHaveBeenCalledWith(
      { code: "ac_1", state: "nonce.sig" },
      expect.objectContaining({ secretKey: expect.any(String) }),
    )
  })
})

describe("an account that cannot charge yet", () => {
  it("is not reported as a failure, because it is how onboarding ends", async () => {
    completeConnect.mockResolvedValue({ ok: true, projectId: "prj_1", chargesEnabled: false })

    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(destination(response).searchParams.get("stripe")).toBe("incomplete")
  })
})

describe("what the browser is told", () => {
  it.each([
    ["state", "expired"],
    ["exchange", "expired"],
    ["no-code", "cancelled"],
    ["account", "failed"],
  ])("tells it %s is %s", async (reason, outcome) => {
    completeConnect.mockResolvedValue({ ok: false, reason, projectId: "prj_1", detail: null })

    const response = await GET(callback("state=s.1"))

    expect(destination(response).searchParams.get("stripe")).toBe(outcome)
  })

  it("says the same word for a state that was unknown and one that was spent", async () => {
    /*
     * Both arrive as `state`. The service does not tell them apart either,
     * which is what makes this true rather than merely tidy.
     */
    completeConnect.mockResolvedValue({ ok: false, reason: "state", projectId: null, detail: null })

    const response = await GET(callback("state=whatever"))

    expect(destination(response).searchParams.get("stripe")).toBe("expired")
    expect(destination(response).searchParams.get("project")).toBeNull()
  })

  it("never carries Stripe's own words, which are about Stripe", async () => {
    /*
     * Read decoded rather than searched for in the URL. A leaked sentence
     * arrives percent- or plus-encoded, so looking for it with its spaces
     * intact finds nothing and passes while the words are right there.
     */
    completeConnect.mockResolvedValue({
      ok: false,
      reason: "exchange",
      projectId: "prj_1",
      detail: "This authorization code has been used.",
    })

    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(destination(response).searchParams.get("stripe")).toBe("expired")
    expect([...destination(response).searchParams.values()]).not.toContain(
      "This authorization code has been used.",
    )
  })
})

describe("what the log is told", () => {
  it("warns about a state that did not verify, with the address truncated", async () => {
    completeConnect.mockResolvedValue({ ok: false, reason: "state", projectId: null, detail: null })

    await GET(callback("state=s.1"))

    expect(warn).toHaveBeenCalledWith(
      "stripe.connect.callback.state_rejected",
      expect.objectContaining({ reason: "state", ip: expect.not.stringContaining("203.0.113.4") }),
    )
  })

  it("does not warn about a merchant pressing cancel, which is ordinary", async () => {
    completeConnect.mockResolvedValue({
      ok: false,
      reason: "no-code",
      projectId: "prj_1",
      detail: null,
    })

    await GET(callback("state=s.1&error=access_denied"))

    expect(warn).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith(
      "stripe.connect.callback.refused",
      expect.objectContaining({ reason: "no-code" }),
    )
  })

  it("keeps Stripe's words for the log, where they are useful", async () => {
    completeConnect.mockResolvedValue({
      ok: false,
      reason: "exchange",
      projectId: "prj_1",
      detail: "This authorization code has been used.",
    })

    await GET(callback("code=ac_1&state=s.1"))

    expect(info).toHaveBeenCalledWith(
      "stripe.connect.callback.refused",
      expect.objectContaining({ detail: "This authorization code has been used." }),
    )
  })
})

describe("somebody trying callbacks", () => {
  it("is turned away before a state is spent", async () => {
    /*
     * A merchant arrives here once. Anything that arrives thirty times in
     * an hour is guessing, and each guess that reached the service would
     * spend a Redis lookup and tell the guesser whether the state existed
     * by how long it took.
     */
    rateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfter: 60 })

    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(completeConnect).not.toHaveBeenCalled()
    expect(destination(response).searchParams.get("stripe")).toBe("failed")
  })

  it("is counted against the address the edge saw", async () => {
    await GET(callback("code=ac_1&state=s.1"))

    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "stripe.connect.callback", subject: "203.0.113.4" }),
    )
  })
})

describe("when Stripe cannot be reached", () => {
  it("sends the merchant somewhere rather than showing a stack trace", async () => {
    completeConnect.mockRejectedValue(new Error("socket hang up"))

    const response = await GET(callback("code=ac_1&state=s.1"))

    expect(response.status).toBe(303)
    expect(destination(response).searchParams.get("stripe")).toBe("failed")
  })
})
