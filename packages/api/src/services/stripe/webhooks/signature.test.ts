import { createHmac } from "node:crypto"

import { describe, expect, it } from "vitest"

import { SIGNATURE_TOLERANCE_SECONDS, verifySignature } from "./signature"

/**
 * The gate in front of the one route an unauthenticated caller can use to
 * tell us a payment succeeded.
 *
 * Three properties carry it. Only our secret produces an accepted signature.
 * Only a recent one is accepted, so a delivery captured once cannot be
 * presented forever. And the timestamp is inside the digest, so it cannot be
 * moved to make an old delivery look current.
 */

/*
 * Written without the `whsec_` prefix a real endpoint secret carries. Secret
 * scanning matches the prefix followed by enough characters, and a fixture
 * that trips it buries a real leak among alerts nobody can act on. Nothing
 * here reads the prefix: the environment schema is what asserts the format,
 * and this function only needs bytes long enough to be a key.
 */
const SECRET = "test-webhook-secret-0123456789abcdef"
const OTHER = "test-webhook-secret-fedcba9876543210"

const BODY = '{"id":"evt_1","type":"payment_intent.succeeded"}'

/** Any fixed time. Only the distance from the header's timestamp matters. */
const NOW = new Date("2026-06-15T12:00:00.000Z")

function at(seconds: number): string {
  return String(Math.floor(NOW.getTime() / 1000) + seconds)
}

function digest(payload: string, secret: string, timestamp: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`, "utf8").digest("hex")
}

/** A header as Stripe writes one. */
function header(payload: string, secret = SECRET, timestamp = at(0)): string {
  return `t=${timestamp},v1=${digest(payload, secret, timestamp)}`
}

function check(header: string, payload = BODY, now = NOW) {
  return verifySignature({ payload, header, secret: SECRET, now })
}

describe("verifySignature", () => {
  it("accepts a delivery Stripe signed", () => {
    expect(check(header(BODY))).toEqual({ ok: true })
  })

  it("refuses a body altered in transit", () => {
    const signed = header(BODY)

    expect(check(signed, '{"id":"evt_1","type":"payment_intent.payment_failed"}')).toEqual({
      ok: false,
      reason: "mismatch",
    })
  })

  it("refuses a signature made with another secret", () => {
    expect(check(header(BODY, OTHER))).toEqual({ ok: false, reason: "mismatch" })
  })

  it("refuses a body re-serialized from its own parse", () => {
    /*
     * The digest is over the bytes, formatting included. This is the mistake
     * the module exists to document: a caller that parses before verifying
     * can never make a real delivery verify.
     */
    const signed = header(BODY)

    expect(check(signed, JSON.stringify(JSON.parse(BODY), null, 2))).toEqual({
      ok: false,
      reason: "mismatch",
    })
  })

  describe("age", () => {
    it("publishes the tolerance it enforces", () => {
      // The suite's boundaries are written as literals, so this is the only
      // place the five minutes docs/phases.md asks for is stated once.
      expect(SIGNATURE_TOLERANCE_SECONDS).toBe(5 * 60)
    })

    it("accepts one signed on the stroke of five minutes", () => {
      expect(check(header(BODY, SECRET, at(-300)))).toEqual({ ok: true })
    })

    it("refuses one signed a second older than that", () => {
      expect(check(header(BODY, SECRET, at(-301)))).toEqual({
        ok: false,
        reason: "stale",
      })
    })

    it("counts the tolerance in whole seconds", () => {
      // Half a second into the current second is the same second. Comparing
      // a fractional now against a whole timestamp would refuse a delivery
      // that arrived exactly on the boundary.
      const now = new Date(NOW.getTime() + 500)

      expect(check(header(BODY, SECRET, at(-300)), BODY, now)).toEqual({
        ok: true,
      })
    })

    it("accepts one from the future, because our clock is the one likely to be wrong", () => {
      expect(check(header(BODY, SECRET, at(3600)))).toEqual({ ok: true })
    })

    it("reports a stale delivery as stale even when its signature is wrong too", () => {
      const old = at(-301)

      expect(check(`t=${old},v1=${digest(BODY, OTHER, old)}`)).toEqual({
        ok: false,
        reason: "stale",
      })
    })

    it("refuses a current timestamp carrying an older delivery's signature", () => {
      // The whole point of signing the timestamp: moving it forward to beat
      // the age check breaks the digest.
      const signed = digest(BODY, SECRET, at(-301))

      expect(check(`t=${at(0)},v1=${signed}`)).toEqual({ ok: false, reason: "mismatch" })
    })
  })

  describe("a header it cannot read", () => {
    it("refuses one with no timestamp", () => {
      expect(check(`v1=${digest(BODY, SECRET, at(0))}`)).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("refuses one with no v1", () => {
      expect(check(`t=${at(0)}`)).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses one signed only with the replayable v0 scheme", () => {
      const timestamp = at(0)

      expect(check(`t=${timestamp},v0=${digest(BODY, SECRET, timestamp)}`)).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("refuses an empty v1", () => {
      expect(check(`t=${at(0)},v1=`)).toEqual({ ok: false, reason: "malformed" })
    })

    it("refuses a timestamp that is not a whole number", () => {
      expect(check(`t=1750000000.5,v1=${digest(BODY, SECRET, "1750000000.5")}`)).toEqual({
        ok: false,
        reason: "malformed",
      })
    })

    it("refuses a header with nothing in it", () => {
      expect(check("")).toEqual({ ok: false, reason: "malformed" })
    })

    it("ignores elements that are not key=value", () => {
      expect(check(`${header(BODY)},nonsense`)).toEqual({ ok: true })
    })

    it("tolerates spaces around the separators", () => {
      const timestamp = at(0)

      expect(check(`t = ${timestamp} , v1 = ${digest(BODY, SECRET, timestamp)}`)).toEqual({
        ok: true,
      })
    })

    it("signs the timestamp as it was written", () => {
      // Normalizing it to a number first would reformat a padded timestamp
      // and stop matching what Stripe signed.
      const padded = `0${at(0)}`

      expect(check(`t=${padded},v1=${digest(BODY, SECRET, padded)}`)).toEqual({ ok: true })
    })

    it("takes the first timestamp when a caller appends a second", () => {
      const timestamp = at(0)

      expect(check(`t=${timestamp},t=${at(-3600)},v1=${digest(BODY, SECRET, timestamp)}`)).toEqual({
        ok: true,
      })
    })
  })

  describe("while a secret is being rolled", () => {
    it("accepts a delivery signed with either of the signatures sent", () => {
      const timestamp = at(0)

      expect(
        check(
          `t=${timestamp},v1=${digest(BODY, OTHER, timestamp)},v1=${digest(BODY, SECRET, timestamp)}`,
        ),
      ).toEqual({ ok: true })
    })

    it("refuses when none of them is ours", () => {
      const timestamp = at(0)

      expect(
        check(
          `t=${timestamp},v1=${digest(BODY, OTHER, timestamp)},v1=${digest("{}", OTHER, timestamp)}`,
        ),
      ).toEqual({ ok: false, reason: "mismatch" })
    })
  })

  describe("a secret that is missing", () => {
    it("throws rather than accepting what it is sent", () => {
      // An unset environment variable arrives as an empty string, and HMAC
      // with an empty key is something any caller can compute.
      expect(() =>
        verifySignature({ payload: BODY, header: header(BODY), secret: "", now: NOW }),
      ).toThrow(RangeError)
    })

    it("throws for one too short to be a Stripe secret", () => {
      expect(() =>
        verifySignature({
          payload: BODY,
          header: header(BODY),
          secret: "short-secret-x",
          now: NOW,
        }),
      ).toThrow(RangeError)
    })
  })
})
