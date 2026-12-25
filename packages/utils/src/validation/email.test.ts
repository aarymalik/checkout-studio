import { describe, expect, it } from "vitest"
import { resendApiKey, sendsNoMail } from "./email"

describe("sendsNoMail", () => {
  it("is true of the placeholder a fresh clone carries", () => {
    expect(sendsNoMail("re_test_replaceme")).toBe(true)
  })

  it("is true of a placeholder however it is spelled around the marker", () => {
    expect(sendsNoMail("replaceme")).toBe(true)
    expect(sendsNoMail("re_replaceme_later")).toBe(true)
  })

  it("is true of no key at all", () => {
    expect(sendsNoMail("")).toBe(true)
  })

  it("is false of a real key", () => {
    expect(sendsNoMail("re_live_abc123")).toBe(false)
  })

  /*
   * The known false positive, pinned rather than hidden. A real key happening
   * to contain the marker would be refused — "replacement" does, which is how
   * this was found. The substring is nine lowercase characters and a Resend
   * key is about thirty, so it is vanishingly unlikely, and the cost if it
   * ever happens is a deployment that refuses to start with a message naming
   * the variable. Matching the example file exactly would be tighter and
   * would stop catching the variants a developer actually writes.
   */
  it("is true of a real key that happens to contain the marker", () => {
    expect(sendsNoMail("re_live_replacement")).toBe(true)
  })
})

describe("resendApiKey", () => {
  it("accepts the placeholder outside production, so a fresh clone starts", () => {
    expect(resendApiKey("development").safeParse("re_test_replaceme").success).toBe(true)
    expect(resendApiKey("test").safeParse("re_test_replaceme").success).toBe(true)
  })

  it("rejects the placeholder in production", () => {
    const result = resendApiKey("production").safeParse("re_test_replaceme")

    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toMatch(/writes mail to the log/)
  })

  it("accepts a real key in production", () => {
    expect(resendApiKey("production").safeParse("re_live_abc123").success).toBe(true)
  })

  it("accepts a real key outside production", () => {
    expect(resendApiKey("development").safeParse("re_live_abc123").success).toBe(true)
  })

  it("rejects an empty value in every environment", () => {
    expect(resendApiKey("production").safeParse("").success).toBe(false)
    expect(resendApiKey("development").safeParse("").success).toBe(false)
  })

  it("rejects a value that is not a string", () => {
    expect(resendApiKey("development").safeParse(undefined).success).toBe(false)
    expect(resendApiKey("development").safeParse(42).success).toBe(false)
  })
})
