import type * as CacheModule from "@checkout-studio/cache"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The token that makes a Connect callback provable.
 *
 * Every case here is somebody presenting a state they should not be able
 * to — one they made up, one they altered, one they have already spent, one
 * for somebody else's project. The store is a map rather than Redis, so
 * these can say what happens when two callbacks arrive together, which is
 * the case a real Redis would make hard to arrange on purpose.
 */

const store = new Map<string, string>()

const { set, consume } = vi.hoisted(() => ({ set: vi.fn(), consume: vi.fn() }))

vi.mock("@checkout-studio/cache", async (importOriginal) => {
  const actual = await importOriginal<typeof CacheModule>()

  return { ...actual, set, consume }
})

const { STATE_TTL_SECONDS, consumeState, issueState } = await import("./state")

const SECRET = "a-connect-state-secret-of-32-chars-plus"
const OTHER_SECRET = "a-different-secret-of-at-least-32-chars"

const FLOW = { projectId: "proj_1", userId: "user_1" }

beforeEach(() => {
  store.clear()
  set.mockReset()
  consume.mockReset()

  set.mockImplementation((key: string, value: unknown) => {
    store.set(key, JSON.stringify(value))

    return Promise.resolve()
  })

  // One command. A second caller finds it already gone.
  consume.mockImplementation((key: string) => {
    const raw = store.get(key)
    store.delete(key)

    return Promise.resolve(raw === undefined ? undefined : JSON.parse(raw))
  })
})

describe("issuing one", () => {
  it("comes back as a nonce and a signature", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}\.[0-9a-f]{64}$/)
  })

  it("carries neither the project nor the user, which a browser could read", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(token).not.toContain("proj_1")
    expect(token).not.toContain("user_1")
  })

  it("remembers them for ten minutes instead", async () => {
    await issueState(FLOW, SECRET)

    expect(set).toHaveBeenCalledWith(
      expect.stringContaining("stripe.connect.state"),
      expect.objectContaining(FLOW),
      { ttl: STATE_TTL_SECONDS },
    )
    expect(STATE_TTL_SECONDS).toBe(600)
  })

  it("is different every time, for the same flow", async () => {
    const first = await issueState(FLOW, SECRET)
    const second = await issueState(FLOW, SECRET)

    expect(first).not.toBe(second)
  })

  it("refuses a secret short enough to guess, before storing anything", async () => {
    await expect(issueState(FLOW, "too-short")).rejects.toThrow(RangeError)

    // Otherwise a record would sit there that nothing could ever redeem.
    expect(set).not.toHaveBeenCalled()
  })
})

describe("spending one", () => {
  it("gives back whose flow it was", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(await consumeState(token, SECRET)).toStrictEqual(FLOW)
  })

  it("can be spent once and not twice", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(await consumeState(token, SECRET)).toStrictEqual(FLOW)
    expect(await consumeState(token, SECRET)).toBeNull()
  })

  it("lets exactly one of two callbacks arriving together through", async () => {
    const token = await issueState(FLOW, SECRET)

    const [first, second] = await Promise.all([
      consumeState(token, SECRET),
      consumeState(token, SECRET),
    ])

    expect([first, second].filter((result) => result !== null)).toHaveLength(1)
  })

  it("keeps each flow apart", async () => {
    const mine = await issueState(FLOW, SECRET)
    const theirs = await issueState({ projectId: "proj_2", userId: "user_2" }, SECRET)

    expect(await consumeState(theirs, SECRET)).toStrictEqual({
      projectId: "proj_2",
      userId: "user_2",
    })
    expect(await consumeState(mine, SECRET)).toStrictEqual(FLOW)
  })
})

describe("a state that cannot prove itself", () => {
  it("refuses one nobody issued", async () => {
    expect(await consumeState("madeup.0000", SECRET)).toBeNull()
  })

  it.each([
    ["no separator", "justanonce"],
    ["an empty nonce", ".signature"],
    ["nothing at all", ""],
  ])("refuses one that is %s", async (_label, token) => {
    expect(await consumeState(token, SECRET)).toBeNull()
    expect(consume).not.toHaveBeenCalled()
  })

  it("refuses one whose signature was changed", async () => {
    const token = await issueState(FLOW, SECRET)
    const [nonce] = token.split(".")

    expect(await consumeState(`${String(nonce)}.${"0".repeat(64)}`, SECRET)).toBeNull()
  })

  it("refuses one signed with another secret", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(await consumeState(token, OTHER_SECRET)).toBeNull()
  })

  it("refuses one whose stored record was rewritten to name another project", async () => {
    /*
     * The threat the signature is for. Redis is shared with rate limits and
     * idempotency keys; a value in it that could be altered to name another
     * project would attach a merchant's Stripe account to somebody else's.
     */
    const token = await issueState(FLOW, SECRET)
    const [nonce] = token.split(".")
    const key = [...store.keys()][0] ?? ""

    store.set(key, JSON.stringify({ projectId: "proj_evil", userId: "user_1", nonce }))

    expect(await consumeState(token, SECRET)).toBeNull()
  })

  it("refuses one whose stored record was rewritten to name another user", async () => {
    const token = await issueState(FLOW, SECRET)
    const [nonce] = token.split(".")
    const key = [...store.keys()][0] ?? ""

    store.set(key, JSON.stringify({ projectId: "proj_1", userId: "user_evil", nonce }))

    expect(await consumeState(token, SECRET)).toBeNull()
  })

  it("refuses one token's signature presented with another's nonce", async () => {
    /*
     * Two tokens for the same flow differ only in their nonce. If the nonce
     * were not signed, either signature would prove either token, and
     * holding one spent token would be holding a key to any other.
     */
    const mine = await issueState(FLOW, SECRET)
    const theirs = await issueState(FLOW, SECRET)

    const [, mySignature] = mine.split(".")
    const [theirNonce] = theirs.split(".")

    expect(await consumeState(`${String(theirNonce)}.${String(mySignature)}`, SECRET)).toBeNull()
  })

  it("refuses a record filed under a nonce that is not its own", async () => {
    /*
     * The reason the signature is taken over the record's nonce rather than
     * the caller's. Verifying against the nonce the caller supplied would
     * let the caller choose part of what is checked, and a record moved to
     * another key would verify happily under it.
     */
    const token = await issueState(FLOW, SECRET)
    const [nonce, signature] = token.split(".")
    const key = [...store.keys()][0] ?? ""

    store.set(key, JSON.stringify({ ...FLOW, nonce: "a-nonce-this-record-was-not-filed-under" }))

    expect(await consumeState(`${String(nonce)}.${String(signature)}`, SECRET)).toBeNull()
  })

  it("spends a token whose signature fails, rather than leaving it to be guessed at", async () => {
    const token = await issueState(FLOW, SECRET)

    expect(await consumeState(token, OTHER_SECRET)).toBeNull()
    // Gone, so nobody can keep trying signatures against the same nonce.
    expect(await consumeState(token, SECRET)).toBeNull()
  })

  it("refuses one the store has forgotten", async () => {
    const token = await issueState(FLOW, SECRET)
    store.clear()

    expect(await consumeState(token, SECRET)).toBeNull()
  })
})
