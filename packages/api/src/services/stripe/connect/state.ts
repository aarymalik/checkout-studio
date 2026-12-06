import { createHmac, randomBytes } from "node:crypto"

import { cacheKey, consume, set } from "@checkout-studio/cache"
import { unambiguous } from "@checkout-studio/utils"

import { secretsMatch } from "../../auth/tokens"

/**
 * The token that makes a Connect callback provable.
 *
 * docs/stripe-integration.md: "Server generates a signed, single-use state
 * token — `state = HMAC(projectId + userId + nonce + expiry)`, stored in
 * Redis, TTL 10 minutes." Stripe hands it back on the redirect, and without
 * it a callback is a URL anybody can construct.
 *
 * What it is defending against is somebody getting a merchant's browser to
 * finish an authorization the merchant did not start — connecting an account
 * the attacker controls to the merchant's project, or the merchant's account
 * to the attacker's. The callback that arrives looks ordinary either way; the
 * state is the only thing that says whose flow it belongs to.
 *
 * ## The nonce is the token, and the signature is about the record
 *
 * What travels is a random nonce and a signature. What is remembered is the
 * project and the user, under that nonce, for ten minutes.
 *
 * The nonce alone would be enough against forgery: 256 bits that nobody can
 * guess, held server-side, is the ordinary way to do this. The signature
 * earns its place against a different threat — a record altered in the store
 * between issuing and returning. Redis is a cache we share with rate limits
 * and idempotency keys, and a value in it that could be rewritten to name
 * another project would be a connection attached to the wrong one.
 *
 * ## Single use, and atomically
 *
 * Read-then-delete is not single use. Two callbacks arriving together both
 * read before either deletes, and both are allowed through, which is exactly
 * the replay the token exists to stop. `consume` is one Redis command.
 *
 * ## Expiry is Redis's, not arithmetic here
 *
 * The TTL is the expiry. A record that has aged out is gone, and a gone
 * record is indistinguishable from one that never existed — which is the
 * answer a caller should get for both.
 */

/** Ten minutes, per the spec. Long enough to authorize, short enough to be useless later. */
export const STATE_TTL_SECONDS = 600

/** 256 bits. A token somebody can guess is not a token. */
const NONCE_BYTES = 32

const MINIMUM_SECRET_LENGTH = 32

/** Whose flow this is. Neither is in the callback Stripe sends back. */
export interface ConnectFlow {
  projectId: string
  userId: string
}

interface StoredFlow extends ConnectFlow {
  nonce: string
}

function keyFor(nonce: string): string {
  return cacheKey("stripe.connect.state", nonce)
}

function signatureFor(flow: StoredFlow, secret: string): string {
  if (secret.length < MINIMUM_SECRET_LENGTH) {
    throw new RangeError(
      `A Connect state secret must be at least ${String(MINIMUM_SECRET_LENGTH)} characters`,
    )
  }

  return createHmac("sha256", secret)
    .update(unambiguous([flow.nonce, flow.projectId, flow.userId]), "utf8")
    .digest("hex")
}

/**
 * Issues one, and remembers what it stands for.
 *
 * The returned string is what goes in the `state` parameter of the
 * authorize URL. It carries no project id and no user id — those are in
 * Redis, because a token a browser holds is a token an attacker may read.
 */
export async function issueState(flow: ConnectFlow, secret: string): Promise<string> {
  const nonce = randomBytes(NONCE_BYTES).toString("base64url")
  const stored: StoredFlow = { ...flow, nonce }

  // Signed before it is stored, so a secret that is too short fails here
  // rather than leaving a record nothing can ever redeem.
  const signature = signatureFor(stored, secret)

  await set(keyFor(nonce), stored, { ttl: STATE_TTL_SECONDS })

  return `${nonce}.${signature}`
}

/**
 * Spends one, or refuses.
 *
 * Null for every way this can fail — malformed, unknown, already spent,
 * expired, or a record that does not match its signature. A caller cannot
 * tell them apart and should not: the only honest answer to a callback that
 * cannot prove itself is to refuse it and log a security event.
 *
 * The record is consumed even when the signature then fails. A token
 * presented once has been used, whatever its signature says, and leaving it
 * for a second attempt would let somebody probe a nonce until it matched.
 */
export async function consumeState(token: string, secret: string): Promise<ConnectFlow | null> {
  const separator = token.indexOf(".")
  if (separator <= 0) return null

  const nonce = token.slice(0, separator)
  const presented = token.slice(separator + 1)

  const stored = await consume<StoredFlow>(keyFor(nonce))
  if (stored === undefined) return null

  /*
   * The nonce from the record rather than from the token. They are the same
   * when nothing is wrong, and signing over the one the caller supplied
   * would let a caller choose part of what is verified.
   */
  if (!secretsMatch(presented, signatureFor(stored, secret))) return null

  return { projectId: stored.projectId, userId: stored.userId }
}
