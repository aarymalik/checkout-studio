import type * as CacheModule from "@checkout-studio/cache"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Finishing what the merchant started.
 *
 * Two properties carry most of the weight. The state is spent on every path
 * out, including the ones that fail — a state left unspent is one somebody
 * can present again with a fresh code. And nothing is written unless the
 * account could actually be read, because a row holding an id and no
 * capabilities is a project that has connected and cannot charge, with
 * nothing to say which of those went wrong.
 */

const store = new Map<string, string>()

const { set, consume, connect } = vi.hoisted(() => ({
  set: vi.fn(),
  consume: vi.fn(),
  connect: vi.fn(),
}))

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, set, consume }
})

vi.mock("@checkout-studio/database", () => ({
  stripeConnectionRepository: { connect },
}))

const { completeConnect } = await import("./complete")
const { issueState } = await import("./state")

const OPTIONS = {
  stateSecret: "a-connect-state-secret-of-32-chars-plus",
  secretKey: "sk_test_platform",
  now: new Date("2026-06-15T12:00:00.000Z"),
}

const FLOW = { projectId: "proj_1", userId: "user_1" }

const fetchMock = vi.fn()

function answers(body: unknown, status = 200): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  )
}

/** The exchange, then the account, in the order they are asked for. */
function answersInTurn(...responses: Array<[unknown, number]>): void {
  for (const [body, status] of responses) {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    )
  }
}

beforeEach(() => {
  store.clear()
  set.mockReset()
  consume.mockReset()
  connect.mockReset()
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)

  set.mockImplementation((key: string, value: unknown) => {
    store.set(key, JSON.stringify(value))

    return Promise.resolve()
  })
  consume.mockImplementation((key: string) => {
    const raw = store.get(key)
    store.delete(key)

    return Promise.resolve(raw === undefined ? undefined : JSON.parse(raw))
  })
  connect.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a merchant who authorized", () => {
  it("records the connection against the project the state names", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    answersInTurn(
      [{ stripe_user_id: "acct_1" }, 200],
      [{ charges_enabled: true, country: "GB" }, 200],
    )

    const result = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(result).toStrictEqual({ ok: true, projectId: "proj_1", chargesEnabled: true })
    expect(connect).toHaveBeenCalledWith(
      { userId: "user_1", projectId: "proj_1" },
      expect.objectContaining({ stripeAccountId: "acct_1", chargesEnabled: true, country: "GB" }),
      OPTIONS.now,
    )
  })

  it("reports an account that connected but cannot charge yet", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    connect.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: false })
    answersInTurn([{ stripe_user_id: "acct_1" }, 200], [{ charges_enabled: false }, 200])

    const result = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(result).toMatchObject({ ok: true, chargesEnabled: false })
  })

  it("spends the state, so the same callback cannot be replayed", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    answersInTurn([{ stripe_user_id: "acct_1" }, 200], [{ charges_enabled: true }, 200])

    await completeConnect({ state, code: "ac_1" }, OPTIONS)

    answersInTurn([{ stripe_user_id: "acct_1" }, 200], [{ charges_enabled: true }, 200])
    const again = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(again).toMatchObject({ ok: false, reason: "state" })
  })
})

describe("a callback that cannot prove itself", () => {
  it("refuses a state nobody issued, and says nothing about the project", async () => {
    const result = await completeConnect({ state: "madeup.0000", code: "ac_1" }, OPTIONS)

    expect(result).toStrictEqual({ ok: false, reason: "state", projectId: null, detail: null })
  })

  it("does not reach Stripe at all", async () => {
    await completeConnect({ state: "madeup.0000", code: "ac_1" }, OPTIONS)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })
})

describe("a merchant who said no", () => {
  it("knows which project they were connecting, so they can be sent back to it", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)

    const result = await completeConnect({ state, code: null }, OPTIONS)

    expect(result).toStrictEqual({
      ok: false,
      reason: "no-code",
      projectId: "proj_1",
      detail: null,
    })
  })

  it("spends the state even so, because the attempt is over", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)

    await completeConnect({ state, code: null }, OPTIONS)
    const again = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(again).toMatchObject({ reason: "state" })
  })

  it("treats a code of spaces as none", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)

    expect(await completeConnect({ state, code: "   " }, OPTIONS)).toMatchObject({
      reason: "no-code",
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("Stripe refused", () => {
  it("reports a code it would not trade, keeping its words for the log", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    answers({ error: "invalid_grant", error_description: "This code has been used." }, 400)

    const result = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(result).toStrictEqual({
      ok: false,
      reason: "exchange",
      projectId: "proj_1",
      detail: "This code has been used.",
    })
    expect(connect).not.toHaveBeenCalled()
  })

  it("writes nothing when the account cannot be read", async () => {
    /*
     * A row holding an id and no capabilities is a project that has
     * connected and cannot charge, with nothing to say whether that is the
     * account's state or our failure to ask.
     */
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    answersInTurn(
      [{ stripe_user_id: "acct_1" }, 200],
      [{ error: { code: "account_invalid", message: "No such account." } }, 403],
    )

    const result = await completeConnect({ state, code: "ac_1" }, OPTIONS)

    expect(result).toMatchObject({ reason: "account", projectId: "proj_1" })
    expect(connect).not.toHaveBeenCalled()
  })

  it("lets an outage through as a throw, rather than as a refusal to retry", async () => {
    const state = await issueState(FLOW, OPTIONS.stateSecret)
    answers({}, 503)

    await expect(completeConnect({ state, code: "ac_1" }, OPTIONS)).rejects.toThrow()
  })
})
