import { createHmac } from "node:crypto"

import { canonicalText } from "@checkout-studio/schema"
import { unambiguous } from "@checkout-studio/utils"
import type { Quote } from "@checkout-studio/types"

import { secretsMatch } from "../../auth/tokens"
import type { UnsignedQuote } from "./quote"

/**
 * Making a quote impossible to alter between being given and being paid.
 *
 * docs/stripe-integration.md: "Quotes are signed and short-lived", with
 * `signature = HMAC(quoteId + sessionId + revisionId + total + currency +
 * lineItemsHash, serverSecret)`.
 *
 * ## The whole quote, not a list of fields
 *
 * This signs every field rather than the six the formula names. The cost is
 * nothing and the benefit is that the list cannot fall behind the type: a
 * field added to a quote later is covered the day it is added, where a
 * handwritten list is covered the day somebody remembers.
 *
 * Two of the omissions mattered already. `expiresAt` is not in the formula,
 * and a signature that does not cover it is a signature over a quote whose
 * expiry can be moved — an hour-old price accepted by writing a later date
 * into the field that says when it dies. The breakdown is not in it either,
 * and while the total is what gets charged, a quote whose `tax` can be edited
 * is a quote that can show a customer one story and charge them another.
 *
 * ## Why the parts are measured before they are joined
 *
 * Concatenation is not injective. Joined plainly, a session of `ab` and a
 * revision of `c` produce the same bytes as `a` and `bc`, so two different
 * quotes can share a signature and one can be presented as the other.
 * `unambiguous` writes each part's length in front, which makes the encoding
 * reversible and the collision impossible. It is shared with Connect's state
 * token, which signs a different list of fields against the same hazard.
 *
 * ## Tampered and expired are different answers
 *
 * They are separate functions because they deserve separate responses. An
 * expired quote is ordinary — somebody left a tab open, and the answer is to
 * price the cart again. A quote whose signature does not match was altered by
 * something between here and the browser, and error-handling.md calls that
 * class of thing `critical`. Returning one boolean for both would throw away
 * the distinction at the only place that can still tell them apart.
 */

/** What the quote belongs to. Neither is inside it, and both must be signed. */
export interface QuoteIdentity {
  /** The checkout session this was quoted for, so it cannot be replayed into another. */
  sessionId: string
  /** The revision it was priced against, so it cannot outlive a republish. */
  revisionId: string
}

/**
 * Short enough to brute-force is not a secret.
 *
 * The same floor the session secret keeps, and checked here as well as in the
 * environment schema: a signing key is the one thing standing between a
 * customer and a price of their choosing, and a misconfiguration that
 * produced valid-looking signatures anybody could forge would look exactly
 * like everything working.
 */
const MINIMUM_SECRET_LENGTH = 32

function digest(quote: UnsignedQuote, identity: QuoteIdentity, secret: string): string {
  if (secret.length < MINIMUM_SECRET_LENGTH) {
    throw new RangeError(
      `A quote signing secret must be at least ${String(MINIMUM_SECRET_LENGTH)} characters`,
    )
  }

  const payload = unambiguous([canonicalText(quote), identity.sessionId, identity.revisionId])

  return createHmac("sha256", secret).update(payload, "utf8").digest("hex")
}

/** The quote, with the signature that proves it is ours. */
export function signQuote(quote: UnsignedQuote, identity: QuoteIdentity, secret: string): Quote {
  return { ...quote, signature: digest(quote, identity, secret) }
}

/**
 * Whether this is the quote we signed, for this session and this revision.
 *
 * Compared in constant time. A comparison that stopped at the first wrong
 * byte would tell a patient caller how much of a signature it had guessed,
 * which over enough attempts is the signature.
 *
 * Says nothing about expiry. See `hasExpired`.
 */
export function verifyQuote(quote: Quote, identity: QuoteIdentity, secret: string): boolean {
  const { signature, ...unsigned } = quote

  return secretsMatch(signature, digest(unsigned, identity, secret))
}

/**
 * Whether the quote is too old to pay against.
 *
 * On the expiry itself it is still good. A quote that died on the stroke of
 * its own deadline would fail for the customer who pressed pay at exactly
 * fifteen minutes, and there is no reason to prefer that reading.
 */
export function hasExpired(quote: Quote | UnsignedQuote, now: Date): boolean {
  const expiresAt = Date.parse(quote.expiresAt)

  // An unparseable date is not a quote we can honour, whatever else is true
  // of it. Treated as dead rather than as immortal.
  if (Number.isNaN(expiresAt)) return true

  return now.getTime() > expiresAt
}
