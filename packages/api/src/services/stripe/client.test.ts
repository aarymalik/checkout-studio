import { AppError } from "@checkout-studio/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { stripeCall } from "./client"

/**
 * Talking to Stripe.
 *
 * The split these protect is between an answer and the absence of one. A
 * refusal is Stripe saying no and the caller has words for it; a timeout or
 * a 5xx is nothing known at all, and a caller that treated one as the other
 * would tell a merchant their code was invalid because a data centre was on
 * fire.
 */

const fetchMock = vi.fn()

const CALL = { url: "https://api.stripe.com/v1/accounts/acct_1", secretKey: "sk_test_platform" }

/*
 * A fresh Response each call. A body can be read once, so one shared
 * object makes the second call look like a Stripe that answered nothing.
 */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

/** What the last request carried. */
function sent(): RequestInit {
  return (fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit])[1]
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("making a call", () => {
  it("authenticates with the platform's key", async () => {
    answers({ id: "acct_1" })

    await stripeCall("op", CALL)

    expect((sent().headers as Record<string, string>)["authorization"]).toBe(
      "Bearer sk_test_platform",
    )
  })

  it("writes by default, because most of what we ask Stripe to do is a change", async () => {
    answers({ id: "acct_1" })

    await stripeCall("op", CALL)

    expect(sent().method).toBe("POST")
  })

  describe("reading something", () => {
    it("asks with a GET", async () => {
      /*
       * Stripe answers a retrieval to a POST as well, treating it as an
       * update with no fields. It is still a write — the write path, the
       * write rate limit, and a refusal outright on an object it will not
       * let you update.
       */
      answers({ id: "acct_1" })

      await stripeCall("op", { ...CALL, method: "GET" })

      expect(sent().method).toBe("GET")
    })

    it("sends no body", async () => {
      answers({ id: "acct_1" })

      await stripeCall("op", { ...CALL, method: "GET", form: { ignored: "x" } })

      expect(sent().body).toBeUndefined()
    })

    it("says nothing about how a body it did not send was encoded", async () => {
      answers({ id: "acct_1" })

      await stripeCall("op", { ...CALL, method: "GET" })

      expect((sent().headers as Record<string, string>)["content-type"]).toBeUndefined()
    })

    it("still authenticates", async () => {
      answers({ id: "acct_1" })

      await stripeCall("op", { ...CALL, method: "GET" })

      expect((sent().headers as Record<string, string>)["authorization"]).toBe(
        "Bearer sk_test_platform",
      )
    })

    it("still acts as the connected account when asked to", async () => {
      answers({ id: "pi_1" })

      await stripeCall("op", { ...CALL, method: "GET", account: "acct_merchant" })

      expect((sent().headers as Record<string, string>)["stripe-account"]).toBe("acct_merchant")
    })
  })

  it("sends the body form-encoded, which is the only kind Stripe takes", async () => {
    answers({ id: "acct_1" })

    await stripeCall("op", { ...CALL, form: { grant_type: "authorization_code", code: "ac_1" } })

    expect((sent().headers as Record<string, string>)["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    )
    expect(String(sent().body)).toBe("grant_type=authorization_code&code=ac_1")
  })

  it("escapes a value that would otherwise end the field", async () => {
    answers({ id: "acct_1" })

    await stripeCall("op", { ...CALL, form: { code: "a&b=c d" } })

    expect(String(sent().body)).toBe("code=a%26b%3Dc+d")
  })

  it("names a connected account only when acting on one", async () => {
    answers({ id: "pi_1" })

    await stripeCall("op", CALL)
    expect((sent().headers as Record<string, string>)["stripe-account"]).toBeUndefined()

    await stripeCall("op", { ...CALL, account: "acct_2" })
    expect((sent().headers as Record<string, string>)["stripe-account"]).toBe("acct_2")
  })

  it("sends an idempotency key only when the caller has one", async () => {
    answers({ id: "pi_1" })

    await stripeCall("op", CALL)
    expect((sent().headers as Record<string, string>)["idempotency-key"]).toBeUndefined()

    await stripeCall("op", { ...CALL, idempotencyKey: "qt_1" })
    expect((sent().headers as Record<string, string>)["idempotency-key"]).toBe("qt_1")
  })

  it("gives back what Stripe sent", async () => {
    answers({ id: "acct_1", charges_enabled: true })

    const result = await stripeCall<{ id: string }>("op", CALL)

    expect(result).toStrictEqual({ ok: true, value: { id: "acct_1", charges_enabled: true } })
  })

  it("carries a deadline, because a hung call is worse than a failed one", async () => {
    answers({ id: "acct_1" })

    await stripeCall("op", CALL)

    expect(sent().signal).toBeInstanceOf(AbortSignal)
  })
})

describe("Stripe said no", () => {
  it("reads the API's shape", async () => {
    answers({ error: { code: "resource_missing", message: "No such account." } }, 404)

    const result = await stripeCall("op", CALL)

    expect(result).toStrictEqual({
      ok: false,
      status: 404,
      code: "resource_missing",
      message: "No such account.",
    })
  })

  it("reads OAuth's different shape", async () => {
    /*
     * The token endpoint answers `error` as a string and the reason in
     * `error_description`. A reader expecting only the API's shape reports
     * nothing useful about the most common failure there is.
     */
    answers(
      { error: "invalid_grant", error_description: "This authorization code has been used." },
      400,
    )

    const result = await stripeCall("op", CALL)

    expect(result).toMatchObject({
      ok: false,
      status: 400,
      message: "This authorization code has been used.",
    })
  })

  it("says something even when the body says nothing", async () => {
    answers({}, 403)

    expect(await stripeCall("op", CALL)).toStrictEqual({
      ok: false,
      status: 403,
      code: null,
      message: "Stripe refused the request with 403",
    })
  })

  it("refuses a success whose body could not be read", async () => {
    /*
     * A proxy answering 200 with an error page. Handed back as a value, the
     * null would be typed as the thing the caller expected and crash on
     * the first field it reached for.
     */
    fetchMock.mockResolvedValue(new Response("<html>hello</html>", { status: 200 }))

    expect(await stripeCall("op", CALL)).toStrictEqual({
      ok: false,
      status: 200,
      code: null,
      message: "Stripe sent no answer.",
    })
  })

  it("survives a body that is not JSON at all", async () => {
    fetchMock.mockResolvedValue(new Response("<html>nope</html>", { status: 400 }))

    expect(await stripeCall("op", CALL)).toMatchObject({ ok: false, status: 400 })
  })

  it("is a value rather than a throw, because the caller has words for it", async () => {
    answers({ error: { code: "invalid_request_error", message: "No." } }, 400)

    await expect(stripeCall("op", CALL)).resolves.toMatchObject({ ok: false })
  })
})

describe("Stripe did not answer", () => {
  it("throws on a deadline, naming what timed out", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"))

    const error = await stripeCall("stripe.connect.exchange", CALL).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe("TIMEOUT")
    expect((error as AppError).message).toContain("stripe.connect.exchange")
  })

  it("throws on a connection that never opened", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))

    const error = await stripeCall("op", CALL).catch((e: unknown) => e)

    expect((error as AppError).code).toBe("NETWORK_ERROR")
  })

  it("throws on a 5xx, which says nothing about our request", async () => {
    answers({ error: { message: "Internal" } }, 500)

    const error = await stripeCall("op", CALL).catch((e: unknown) => e)

    expect((error as AppError).code).toBe("SERVICE_UNAVAILABLE")
  })

  it("treats every 5xx alike", async () => {
    answers({}, 503)

    await expect(stripeCall("op", CALL)).rejects.toThrow()
  })
})
