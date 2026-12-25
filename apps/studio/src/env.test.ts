import { afterEach, describe, expect, it, vi } from "vitest"
import { EnvironmentError } from "@checkout-studio/utils"
import { getEnv, resetEnvForTesting } from "./env"

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvForTesting()
})

describe("application environment", () => {
  it("validates the environment the setup file provides", () => {
    expect(getEnv().NODE_ENV).toBe("test")
  })

  it("caches the result rather than re-parsing on every access", () => {
    expect(getEnv()).toBe(getEnv())
  })

  it("fails with a message naming the missing variable", () => {
    resetEnvForTesting()
    vi.stubEnv("DATABASE_URL", undefined)

    expect(() => getEnv()).toThrow(EnvironmentError)
    expect(() => getEnv()).toThrow(/DATABASE_URL/)
  })

  it("refuses a live Stripe secret key outside production", () => {
    resetEnvForTesting()
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_realmoney")

    expect(() => getEnv()).toThrow(/only be used in production/)
  })

  it("refuses a malformed URL", () => {
    resetEnvForTesting()
    vi.stubEnv("APP_URL", "not-a-url")

    expect(() => getEnv()).toThrow(/APP_URL/)
  })

  it("accepts the placeholder mail key a fresh clone has", () => {
    resetEnvForTesting()
    vi.stubEnv("RESEND_API_KEY", "re_test_replaceme")

    expect(getEnv().RESEND_API_KEY).toBe("re_test_replaceme")
  })

  /*
   * A fresh module, because `nodeEnv` is read once at module scope — the same
   * reason the Stripe keys cannot be tested this way from here. Proves the
   * wiring rather than the rule: what the rule does is `resendApiKey`'s own
   * test, in packages/utils.
   */
  it("refuses the placeholder mail key in production", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("RESEND_API_KEY", "re_test_replaceme")
    vi.resetModules()

    const fresh = await import("./env")

    expect(() => fresh.getEnv()).toThrow(/RESEND_API_KEY/)
  })

  it("accepts a real mail key in production", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("RESEND_API_KEY", "re_live_abc123")
    vi.resetModules()

    const fresh = await import("./env")

    expect(fresh.getEnv().RESEND_API_KEY).toBe("re_live_abc123")
  })
})
