import { createHmac } from "node:crypto"

import { secretsMatch } from "../../auth/tokens"

/**
 * Proving a webhook came from Stripe.
 *
 * docs/phases.md puts verification first in the pipeline — "verify → dedupe →
 * persist → acknowledge → process" — and docs/security.md lists webhook
 * signature forgery among the threats this phase has to answer. The endpoint
 * is the one route in the product that an unauthenticated caller can use to
 * tell us a payment succeeded, so everything downstream of it is only as
 * trustworthy as this function.
 *
 * Stripe signs `${timestamp}.${body}` with the endpoint's secret and sends
 * the result in `stripe-signature`, alongside the timestamp it used:
 *
 *   t=1492774577,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e1
 *
 * ## The body has to be the bytes that arrived
 *
 * Not a parsed object serialized again. `JSON.stringify` of a parsed payload
 * reorders nothing but reformats everything, and the digest is over the
 * formatting as much as the content, so a re-serialized body never matches.
 * The caller reads the request body as text once and passes it here before
 * anything parses it. A body that was not valid UTF-8 decodes with
 * replacement characters and fails the comparison, which is the right answer:
 * Stripe sends JSON.
 *
 * ## Why the age is checked here
 *
 * A signature proves who wrote the bytes, never when they were sent. Without
 * the timestamp a delivery captured once could be presented again forever,
 * and it would verify every time. The timestamp is inside the digest, so it
 * cannot be moved without the secret, and refusing an old one closes the
 * replay window to the five minutes docs/phases.md asks for.
 *
 * That is a narrower defence than it looks: the event id is still deduped
 * downstream. The two overlap on purpose, because dedupe is a record that can
 * be pruned and this is arithmetic that cannot fail open.
 *
 * ## One-sided, deliberately
 *
 * A timestamp from the future is accepted. Our clock is the one more likely
 * to be wrong, and a server running a minute slow would otherwise reject
 * every live delivery while looking perfectly healthy. Nothing is gained by
 * the other half of the check either: a future timestamp still has to be
 * signed, and signing is what an attacker cannot do.
 */

/** Five minutes, per docs/phases.md. */
export const SIGNATURE_TOLERANCE_SECONDS = 300

/**
 * The only scheme we accept.
 *
 * Stripe's test tooling also sends `v0`, which signs the body alone and is
 * therefore replayable by anyone who ever saw one delivery. Accepting it
 * because it is present in test mode is how test mode becomes a bypass.
 */
const SCHEME = "v1"

/**
 * A secret short enough to be absent.
 *
 * An unset environment variable arrives here as an empty string, and HMAC
 * with an empty key is something any caller can compute — a missing secret
 * would turn this function from a gate into a formality, and every forged
 * delivery would be accepted by a server that looked configured. Stripe's own
 * endpoint secrets are far longer than this, so the floor only ever catches
 * the misconfiguration.
 */
const MINIMUM_SECRET_LENGTH = 32

export interface SignedDelivery {
  /** The request body exactly as it arrived, before anything parsed it. */
  payload: string
  /** The `stripe-signature` header. */
  header: string
  /** The endpoint's signing secret, as Stripe issued it. */
  secret: string
  /** When the delivery is being read, for the age check. */
  now: Date
}

export type SignatureRefusal =
  /** No timestamp, no `v1`, or a timestamp that is not a whole number. */
  | "malformed"
  /** Signed longer ago than the tolerance allows. */
  | "stale"
  /** Well-formed and current, but signed by something other than our secret. */
  | "mismatch"

export type SignatureCheck = { ok: true } | { ok: false; reason: SignatureRefusal }

interface ParsedHeader {
  /** The timestamp as it was written, which is the form Stripe signed. */
  signedAt: string
  /** The same value as a number, for the age check only. */
  timestamp: number
  /** Every `v1` in the header. Stripe sends more than one while a secret is rolled. */
  signatures: string[]
}

/** Seconds since the epoch, as a whole number and nothing else. */
const TIMESTAMP = /^\d+$/

function parse(header: string): ParsedHeader | null {
  let signedAt: string | undefined
  const signatures: string[] = []

  for (const element of header.split(",")) {
    const separator = element.indexOf("=")
    if (separator <= 0) continue

    const key = element.slice(0, separator).trim()
    const value = element.slice(separator + 1).trim()

    /*
     * The first timestamp wins. A header carrying two is not something
     * Stripe sends, and it does not matter which is taken anyway: the same
     * value is used for the age check and for the digest, so a second one
     * appended by a caller cannot make a stale delivery look current
     * without also breaking the signature.
     */
    if (key === "t" && signedAt === undefined) {
      if (!TIMESTAMP.test(value)) return null
      signedAt = value
    }

    if (key === SCHEME && value !== "") signatures.push(value)
  }

  if (signedAt === undefined || signatures.length === 0) return null

  return { signedAt, timestamp: Number(signedAt), signatures }
}

/**
 * Whether Stripe signed this body, recently enough to act on.
 *
 * The three refusals are separated because the caller answers them
 * differently in a log: a malformed header is usually somebody scanning, a
 * stale one is a retry or a clock, and a mismatch is the one that means a
 * well-formed delivery was signed by something that is not Stripe. All three
 * get the same 400 — telling a caller which part of its forgery was wrong
 * only helps the caller.
 *
 * Throws if the secret is missing. A misconfigured server should fail loudly
 * rather than accept whatever it is sent.
 */
export function verifySignature(delivery: SignedDelivery): SignatureCheck {
  if (delivery.secret.length < MINIMUM_SECRET_LENGTH) {
    throw new RangeError(
      `A Stripe webhook secret must be at least ${String(MINIMUM_SECRET_LENGTH)} characters`,
    )
  }

  const parsed = parse(delivery.header)
  if (parsed === null) return { ok: false, reason: "malformed" }

  /*
   * On the tolerance itself it is still good, which is the reading `hasExpired`
   * takes of a quote's deadline. Two boundaries in one product disagreeing by a
   * second is the kind of thing that costs an afternoon.
   */
  const age = Math.floor(delivery.now.getTime() / 1000) - parsed.timestamp
  if (age > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "stale" }

  const expected = createHmac("sha256", delivery.secret)
    .update(`${parsed.signedAt}.${delivery.payload}`, "utf8")
    .digest("hex")

  /*
   * Compared in constant time, and every candidate is compared even once one
   * has matched. A comparison that stopped early would tell a patient caller
   * how much of a signature it had guessed, which over enough attempts is the
   * signature.
   */
  const matched = parsed.signatures.reduce(
    (found, candidate) => secretsMatch(candidate, expected) || found,
    false,
  )

  return matched ? { ok: true } : { ok: false, reason: "mismatch" }
}
