import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { exchangeCode, fetchAccount } from "./exchange"

/**
 * Turning a code into an account we can charge on.
 *
 * The test worth reading twice is that the tokens are discarded. Connect
 * Standard was chosen so that we never custody a merchant's credentials,
 * and the exchange hands us some anyway — so the thing to prove is that
 * nothing keeps them.
 */

const KEY = "sk_test_platform"

const fetchMock = vi.fn()

function answers(body: unknown, status = 200): void {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  )
}

function sent(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return { url, init }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("exchanging the code", () => {
  it("asks Stripe's OAuth endpoint, with the grant it expects", async () => {
    answers({ stripe_user_id: "acct_1", access_token: "sk_live_merchant" })

    await exchangeCode("ac_123", KEY)

    expect(sent().url).toBe("https://connect.stripe.com/oauth/token")
    expect(String(sent().init.body)).toBe("grant_type=authorization_code&code=ac_123")
  })

  it("keeps the account id and nothing else", async () => {
    /*
     * The answer carries keys for the merchant's account. Connect Standard
     * was chosen so we never hold those — one breach of thousands of
     * merchants' credentials ends the company — so the shape of what comes
     * back out is the proof.
     */
    answers({
      stripe_user_id: "acct_1",
      access_token: "sk_live_merchant_secret",
      refresh_token: "rt_merchant_secret",
      stripe_publishable_key: "pk_live_merchant",
    })

    const result = await exchangeCode("ac_123", KEY)

    expect(result).toStrictEqual({ ok: true, value: "acct_1" })
    expect(JSON.stringify(result)).not.toContain("sk_live_merchant_secret")
    expect(JSON.stringify(result)).not.toContain("rt_merchant_secret")
  })

  it("passes a refusal through, which a used code is", async () => {
    answers(
      { error: "invalid_grant", error_description: "This authorization code has been used." },
      400,
    )

    expect(await exchangeCode("ac_123", KEY)).toMatchObject({
      ok: false,
      status: 400,
      message: "This authorization code has been used.",
    })
  })

  it("refuses an answer that names no account, rather than storing an empty one", async () => {
    answers({ access_token: "sk_live_merchant" })

    expect(await exchangeCode("ac_123", KEY)).toMatchObject({
      ok: false,
      message: "Stripe did not say which account was connected.",
    })
  })

  it("refuses an account id that is there but empty", async () => {
    answers({ stripe_user_id: "" })

    expect(await exchangeCode("ac_123", KEY)).toMatchObject({ ok: false })
  })
})

describe("asking what the account can do", () => {
  it("asks about that account", async () => {
    answers({ charges_enabled: true })

    await fetchAccount("acct_1", KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/accounts/acct_1")
  })

  it("asks without changing anything", async () => {
    // Retrieving an account over POST is an update with no fields, which
    // Stripe answers and which is still a write.
    answers({ charges_enabled: true })

    await fetchAccount("acct_1", KEY)

    expect(sent().init.method).toBe("GET")
  })

  it("escapes an account id rather than pasting it into a path", async () => {
    answers({ charges_enabled: true })

    await fetchAccount("acct/../../tokens", KEY)

    expect(sent().url).toBe("https://api.stripe.com/v1/accounts/acct%2F..%2F..%2Ftokens")
  })

  it("reads what the database records", async () => {
    answers({
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
      default_currency: "gbp",
      country: "GB",
      capabilities: { card_payments: "active" },
      requirements: { currently_due: [] },
    })

    expect(await fetchAccount("acct_1", KEY)).toStrictEqual({
      ok: true,
      value: {
        stripeAccountId: "acct_1",
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        defaultCurrency: "gbp",
        country: "GB",
        capabilities: { card_payments: "active" },
        requirements: { currently_due: [] },
      },
    })
  })

  it("reads a missing flag as cannot, not as undefined", async () => {
    /*
     * An account that has authorized is not an account that can charge. A
     * field absent from another company's API must land as false, or the
     * first thing to test it with `!== false` lets a payment through.
     */
    answers({})

    expect(await fetchAccount("acct_1", KEY)).toStrictEqual({
      ok: true,
      value: {
        stripeAccountId: "acct_1",
        chargesEnabled: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        defaultCurrency: null,
        country: null,
        capabilities: {},
        requirements: {},
      },
    })
  })

  it.each([
    ["a string", "true"],
    ["a number", 1],
    ["nothing", null],
  ])("reads a flag that is %s as cannot", async (_label, charges_enabled) => {
    answers({ charges_enabled })

    const result = await fetchAccount("acct_1", KEY)

    expect(result.ok && result.value.chargesEnabled).toBe(false)
  })

  it("reads capabilities that are not an object as none", async () => {
    answers({ capabilities: ["card_payments"], requirements: "none" })

    const result = await fetchAccount("acct_1", KEY)

    expect(result.ok && result.value.capabilities).toStrictEqual({})
    expect(result.ok && result.value.requirements).toStrictEqual({})
  })

  it("passes a refusal through, which a deauthorized account is", async () => {
    answers({ error: { code: "account_invalid", message: "No such account." } }, 403)

    expect(await fetchAccount("acct_1", KEY)).toMatchObject({ ok: false, code: "account_invalid" })
  })
})
