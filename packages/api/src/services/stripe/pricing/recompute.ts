import { canonicalText } from "@checkout-studio/schema"
import type { CheckoutSchema } from "@checkout-studio/schema"
import type { CouponWithUse } from "@checkout-studio/database"
import type { Quote, Selections } from "@checkout-studio/types"

import { buildQuote, type UnsignedQuote } from "./quote"
import { hasExpired, verifyQuote, type QuoteIdentity } from "./sign"

/**
 * Checking a quote at the moment somebody pays against it.
 *
 * docs/stripe-integration.md: "Not merely verified — recomputed from
 * scratch. Verifying a signature proves the quote was not tampered with.
 * Recomputing proves the price did not change underneath it — a coupon
 * expiring, inventory running out, a merchant editing a price mid-session."
 *
 * Three questions, in an order that matters.
 *
 * ## Is it ours
 *
 * The signature, against this session and this revision. A quote that does
 * not verify is not a stale quote, it is an altered one, and nothing further
 * is worth asking about it.
 *
 * ## Is it still alive
 *
 * Fifteen minutes. Checked before the recomputation rather than after,
 * because an expired quote and a drifted one want different words — "your
 * basket has been waiting a while" against "the price has changed" — and a
 * stale quote that also drifted should get the first.
 *
 * ## Does it still say what it said
 *
 * The cart is priced again, now, against the revision being served and the
 * coupon as it stands this second. Everything but the quote's own identity
 * is compared: not the total alone, because a cart whose lines moved and
 * whose total did not is still a cart nobody agreed to.
 *
 * `quoteId` and `expiresAt` are excluded because they are properties of the
 * quote rather than of the price. The recomputation mints its own and they
 * will never match.
 */

export type RecomputeRefusal =
  /** Altered, or presented for another session. error-handling.md: critical. */
  | "signature"
  /** Ours, and too old to pay against. */
  | "expired"
  /**
   * Ours, alive, and no longer true.
   *
   * Includes a coupon that has since expired or run out. From where the
   * customer stands their discount has gone, which is the price changing
   * rather than a cart that cannot be priced.
   */
  | "drift"
  /** The cart cannot be priced at all now, which a republish can cause. */
  | "unpriceable"

export type RecomputeResult =
  { ok: true; quote: Quote } | { ok: false; reason: RecomputeRefusal; detail: string | null }

export interface RecomputeInput {
  /** What the browser presented. */
  presented: Quote
  /** The selections it claims to price. Recomputed from, never trusted. */
  selections: Selections
  /** The revision being served, which a republish may have changed. */
  schema: CheckoutSchema
  /** The coupon as it stands now, or null. Looked up again on purpose. */
  coupon: CouponWithUse | null
  identity: QuoteIdentity
  secret: string
  now: Date
}

/**
 * Which quote it is, rather than what it costs.
 *
 * Excluded from the comparison because a rebuild mints its own and they
 * will never match. Listed rather than picked out of the type so that a
 * field added to a quote later is compared by default — the wrong way round
 * costs a false drift, and the right way round would let a new field change
 * underneath somebody unnoticed.
 *
 * `quoteId` is equal by construction today, because the rebuild is given
 * the presented one. It stays on the list so that the comparison remains
 * about the price if that ever stops being true, which means no test can
 * tell whether it is here — it is on the list for the next reader rather
 * than for today's behaviour.
 */
const IDENTITY_FIELDS = ["quoteId", "expiresAt", "signature"] as const

/** Everything about a quote except which quote it is. */
function priceOf(quote: Quote | UnsignedQuote): string {
  const price: Record<string, unknown> = { ...quote }

  for (const field of IDENTITY_FIELDS) delete price[field]

  return canonicalText(price)
}

export function recomputeQuote(input: RecomputeInput): RecomputeResult {
  if (!verifyQuote(input.presented, input.identity, input.secret)) {
    return { ok: false, reason: "signature", detail: null }
  }

  if (hasExpired(input.presented, input.now)) {
    return { ok: false, reason: "expired", detail: null }
  }

  const rebuilt = buildQuote({
    schema: input.schema,
    selections: input.selections,
    coupon: input.coupon,
    /*
     * The presented quote's own id. Nothing reads it here — it is excluded
     * from the comparison — but minting a second id for a quote that is
     * about to be found identical would put a stranger in the logs.
     */
    quoteId: input.presented.quoteId,
    now: input.now,
  })

  if (!rebuilt.ok) {
    /*
     * A coupon that no longer applies is the price changing, not a cart
     * that cannot be priced. The customer's discount has gone and the
     * answer is a new quote without it — which is what `drift` means to a
     * caller, where `unpriceable` means reload the page.
     */
    const reason = rebuilt.problem.code === "coupon-rejected" ? "drift" : "unpriceable"

    return { ok: false, reason, detail: rebuilt.reason }
  }

  if (priceOf(rebuilt.quote) !== priceOf(input.presented)) {
    return { ok: false, reason: "drift", detail: null }
  }

  return { ok: true, quote: input.presented }
}
