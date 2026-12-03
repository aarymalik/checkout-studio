/**
 * What a coupon takes off, and whether it may.
 *
 * docs/stripe-integration.md sets out the order: look the code up, validate
 * it, apply it to the quote as a discount line, and only later — at intent
 * creation — hold a redemption. This is the middle of that. It is given a
 * coupon that has already been found and asked whether it applies to this
 * cart, and for how much.
 *
 * Finding it is the repository's job and holding it is step 7's. Both touch
 * the database and neither is here, which is what lets every rule below be
 * checked against a plain object.
 *
 * ## Why a refusal here says what went wrong
 *
 * `lines.ts` refuses every malformed cart with the same bland sentence,
 * because a cart the browser did not build is somebody taking the checkout
 * apart. A coupon is the opposite: a customer typed a word, and the only
 * useful answer names the reason it did not work. Nothing here is a secret —
 * that a code has expired is a fact the merchant printed on the voucher.
 *
 * What is still not said is anything the customer did not already know. No
 * message names another coupon, a product they did not select, or how many
 * redemptions are left.
 *
 * ## A rejected coupon is not a failed quote
 *
 * It is returned as a `coupon-rejected` problem, which the provider handles
 * by dropping the code and pricing the cart again. The cart never changed —
 * a coupon that was not applied changed nothing — so the total already on
 * screen is still right.
 */

import type { QuoteLineItem, QuoteProblem } from "@checkout-studio/types"

import type { PricedLines } from "./lines"

/**
 * A percent coupon's `value`, in hundredths of a per cent.
 *
 * **1000 is ten per cent.** This is the convention the rest of the money in
 * this product already uses: a price is stored in hundredths of a pound, so a
 * rate is stored in hundredths of a per cent. Both are integers, because
 * floating point near money is how a penny goes missing, and both are
 * converted where a merchant types them — the inspector shows "£19.99" and
 * stores 1999, and it shows "10%" and stores 1000.
 *
 * It is written here, in `schema.prisma` beside the column, and in
 * docs/database.md, because a dashboard that stored 10 for ten per cent would
 * discount a hundredth of what it promised and nothing would fail.
 */
const PERCENT_SCALE = 10_000

export interface CouponRecord {
  code: string
  type: "percent" | "fixed"
  value: number
  /** Set on fixed-amount coupons, which only make sense in one currency. */
  currency: string | null
  minimumAmount: number | null
  /** Empty means the whole order. */
  appliesToNodeIds: readonly string[]
  startsAt: Date | null
  endsAt: Date | null
  maxRedemptions: number | null
  active: boolean
}

export interface DiscountContext {
  /** Held plus redeemed, counted by the caller in one transaction. */
  redemptions: number
  now: Date
}

export interface Discount {
  /** Positive, in minor units. The quote carries it positive and shows it negative. */
  amount: number
  line: QuoteLineItem
}

/**
 * A refusal the customer reads, and a reason only the log sees.
 *
 * The two differ here only for a coupon the *merchant* got wrong — a percent
 * of nothing, a fixed amount in no currency. The customer is told the code is
 * unavailable, because from where they stand it is, and the log is told the
 * coupon is misconfigured, because somebody should go and fix it.
 */
export type DiscountResult =
  { ok: true; discount: Discount } | { ok: false; problem: QuoteProblem; reason: string }

function reject(code: string, message: string, reason?: string): DiscountResult {
  return {
    ok: false,
    problem: { code: "coupon-rejected", message, couponCode: code },
    reason: reason ?? message,
  }
}

/**
 * What this coupon is allowed to come off.
 *
 * An empty `appliesToNodeIds` means the whole order. A coupon that names
 * products discounts only those, and only the ones actually in the cart —
 * which is also how a coupon comes to apply to nothing at all.
 *
 * Shipping and tax are not in this sum. They are not lines yet, and when they
 * are they are not what a product discount is a discount on.
 */
function discountable(lines: PricedLines, nodeIds: readonly string[]): number {
  if (nodeIds.length === 0) return lines.subtotal

  const named = new Set(nodeIds)

  return lines.lineItems
    .filter((line) => named.has(line.nodeId))
    .reduce((sum, line) => sum + line.amount, 0)
}

/**
 * Works out what a coupon takes off this cart.
 *
 * ## Rounding, and why it is not `roundToCharge`
 *
 * A percentage makes the first fraction in the quote, and the contract says
 * every amount is a whole number of minor units, so the discount is rounded
 * to one. It is *not* rounded to what the currency will accept: that is the
 * total's rule, the total is the thing being charged, and a component rounded
 * to a currency's granularity as well would be the same rounding applied
 * twice. `roundToCharge` belongs to the stage that assembles the total.
 *
 * ## It can never exceed what it applies to
 *
 * A fixed coupon worth more than the order discounts the order, not more.
 * Otherwise a £50 code on a £19.99 cart would owe the customer money, and the
 * cheapest way to find that bug is in production.
 */
export function applyCoupon(
  lines: PricedLines,
  coupon: CouponRecord,
  context: DiscountContext,
): DiscountResult {
  const { code } = coupon

  if (!coupon.active) return reject(code, "This code is no longer available.")

  if (coupon.startsAt !== null && context.now < coupon.startsAt) {
    return reject(code, "This code is not available yet.")
  }
  if (coupon.endsAt !== null && context.now > coupon.endsAt) {
    return reject(code, "This code has expired.")
  }

  if (coupon.maxRedemptions !== null && context.redemptions >= coupon.maxRedemptions) {
    return reject(code, "This code has been fully redeemed.")
  }

  if (coupon.currency !== null && coupon.currency.toUpperCase() !== lines.currency.toUpperCase()) {
    return reject(code, "This code cannot be used in this currency.")
  }

  if (coupon.minimumAmount !== null && lines.subtotal < coupon.minimumAmount) {
    /*
     * Deliberately without the figure. Saying it would mean formatting money
     * on the server, and the one formatter this product has lives in the
     * checkout plugin, which this may not import. Recorded in phases.md.
     */
    return reject(code, "Your order is below the minimum for this code.")
  }

  const base = discountable(lines, coupon.appliesToNodeIds)
  if (base <= 0) {
    return reject(code, "This code does not apply to anything in your order.")
  }

  if (!Number.isInteger(coupon.value) || coupon.value <= 0) {
    return reject(
      code,
      "This code is no longer available.",
      `coupon ${code} has a value of ${String(coupon.value)}`,
    )
  }

  const raw = coupon.type === "percent" ? (base * coupon.value) / PERCENT_SCALE : coupon.value
  const amount = Math.min(Math.round(raw), base)

  if (amount <= 0) {
    return reject(
      code,
      "This code does not apply to anything in your order.",
      `coupon ${code} rounds to nothing against ${String(base)}`,
    )
  }

  return {
    ok: true,
    discount: {
      amount,
      line: {
        /*
         * A discount belongs to no node. The field is on every line item
         * because a product's does, and nothing reads it for the other kinds.
         */
        nodeId: "",
        kind: "discount",
        label: code,
        quantity: 1,
        unitAmount: -amount,
        amount: -amount,
      },
    },
  }
}
