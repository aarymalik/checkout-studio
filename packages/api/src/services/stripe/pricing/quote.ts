/**
 * The five stages, in the one order that gives the right answer.
 *
 * Each stage is a pure function of plain objects and has been testable on its
 * own since it was written. This is where they meet, and the only thing it
 * adds is sequence — which is not a detail, because three of the stages read
 * what the ones before them produced:
 *
 * ```
 * lines      the cart, priced from the revision
 *   ↓ subtotal
 * discount   needs the subtotal, and which lines a coupon names
 *   ↓ subtotal − discount
 * shipping   needs that, because a threshold measured before a discount
 *            would let a coupon buy free delivery
 *   ↓ + shipping
 * tax        needs all three: the discounted goods and the delivery
 *   ↓
 * totals     adds them up and rounds, once, at the end
 * ```
 *
 * Run out of order it does not fail. It charges a different number, which is
 * why the tests here assert the arithmetic of a full cart rather than that
 * each stage was called.
 *
 * ## Unsigned on purpose
 *
 * What comes back is everything but the signature. Signing is the next step
 * and belongs to its own module — a quote assembled here and signed there
 * cannot be half-signed by a mistake in this file, and a test of the
 * arithmetic does not need a secret.
 *
 * ## A refused coupon is not a refused quote
 *
 * `lines.ts` refusals mean the cart cannot be priced, and say so blandly.
 * A coupon refusal is a customer typing a word, carries the reason, and is
 * passed through exactly as the discount stage wrote it — the provider
 * handles `coupon-rejected` by dropping the code and asking again, and the
 * total already on screen is still correct because the cart never changed.
 */

import type { CheckoutSchema } from "@checkout-studio/schema"
import type { CouponWithUse } from "@checkout-studio/database"
import type { Quote, QuoteLineItem, QuoteProblem, Selections } from "@checkout-studio/types"

import { applyCoupon } from "./discount"
import { priceLines } from "./lines"
import { shippingFor } from "./shipping"
import { taxFor } from "./tax"
import { totalsFor } from "./totals"

/** docs/stripe-integration.md: "expiry = 15 minutes". */
export const QUOTE_LIFETIME_MS = 15 * 60 * 1000

/** Everything a quote is, before the signature that makes it tamper-evident. */
export type UnsignedQuote = Omit<Quote, "signature">

export type QuoteOutcome =
  { ok: true; quote: UnsignedQuote } | { ok: false; problem: QuoteProblem; reason: string }

export interface QuoteInputs {
  /** The revision the renderer served. Pricing never reads any other. */
  schema: CheckoutSchema
  selections: Selections
  /**
   * The coupon the code names, already looked up, or null when there is no
   * such code. Looking it up is the repository's job; whether it may be used
   * is the discount stage's, and neither is this module's.
   */
  coupon: CouponWithUse | null
  quoteId: string
  now: Date
}

function typed(code: string | undefined): string | null {
  const trimmed = code?.trim() ?? ""

  return trimmed === "" ? null : trimmed
}

export function buildQuote(inputs: QuoteInputs): QuoteOutcome {
  const { schema, selections, coupon, now } = inputs

  const priced = priceLines(schema, selections)
  if (!priced.ok) return { ok: false, problem: priced.problem, reason: priced.reason }

  const lineItems: QuoteLineItem[] = [...priced.lines.lineItems]
  let discount = 0

  const code = typed(selections.couponCode)

  if (code !== null) {
    if (coupon === null) {
      return {
        ok: false,
        problem: {
          code: "coupon-rejected",
          message: "We do not recognise that code.",
          couponCode: code,
        },
        reason: `no coupon named ${code}`,
      }
    }

    const applied = applyCoupon(priced.lines, coupon.coupon, {
      redemptions: coupon.redemptions,
      now,
    })

    if (!applied.ok) return { ok: false, problem: applied.problem, reason: applied.reason }

    discount = applied.discount.amount
    /*
     * Kept though nothing renders it yet. The Order Summary draws
     * `quote.discount`, which is a number — this line is the only place the
     * quote records *which* coupon produced it, and an order that cannot say
     * that is an order nobody can answer a question about later.
     */
    lineItems.push(applied.discount.line)
  }

  const shipping = shippingFor(
    schema.settings.shipping,
    selections.shippingMethodId,
    priced.lines.subtotal - discount,
  )

  /*
   * The tax travels with whether it is already in the prices, because the
   * total has to know. Where it is, the subtotal is the whole of what is
   * owed and adding the tax again charges it twice — which is what this did
   * on its first inclusive cart, and what the shape now prevents.
   */
  const rate = schema.settings.tax
  const tax =
    rate === undefined
      ? null
      : {
          amount: taxFor(
            {
              subtotal: priced.lines.subtotal,
              discount,
              shipping: shipping?.amount ?? 0,
            },
            rate,
          ),
          included: rate.inclusive,
        }

  const amounts = totalsFor({
    currency: priced.lines.currency,
    subtotal: priced.lines.subtotal,
    discount,
    shipping: shipping?.amount ?? 0,
    ...(tax === null ? {} : { tax }),
  })

  return {
    ok: true,
    quote: {
      quoteId: inputs.quoteId,
      expiresAt: new Date(now.getTime() + QUOTE_LIFETIME_MS).toISOString(),
      currency: priced.lines.currency,
      lineItems,
      ...amounts,
      /*
       * Absent rather than empty when the page has no delivery, which is what
       * the contract asks for: a page with nothing to choose should not have
       * to say so with an empty array.
       */
      ...(shipping === null ? {} : { shippingMethods: shipping.methods }),
      ...(shipping?.methodId === undefined ? {} : { shippingMethodId: shipping.methodId }),
      notices: [],
    },
  }
}
