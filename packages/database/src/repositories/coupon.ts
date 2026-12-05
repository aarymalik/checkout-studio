import "server-only"

import { prisma } from "../client"

/**
 * The coupons a project's checkouts accept.
 *
 * ## Not tenant-scoped, like the published pages next door
 *
 * A customer typing a discount code has no account, so there is no user id to
 * start from. What stands in for ownership is the project id, and the caller
 * does not get that from the request either — it comes off the published
 * revision the renderer already resolved. A browser can choose which code to
 * try and never which project to try it against.
 *
 * ## Found and counted together
 *
 * The pricing engine needs the coupon and the number of redemptions against
 * it to answer one question, so one call answers it. This count is advisory:
 * it decides what a quote says, and a quote is a statement about now rather
 * than a reservation. docs/stripe-integration.md puts the authoritative check
 * where it belongs — at intent creation, which re-validates and holds a
 * redemption in a single transaction. Two customers can therefore be quoted
 * the last redemption of a coupon, and exactly one of them will get it.
 *
 * ## What counts as used
 *
 * Redeemed rows, and held rows that have not expired. A hold is a customer
 * part-way through paying; the spec releases one after thirty minutes, and
 * until the job that does that exists — or on the day it is late — an expired
 * hold must not keep a coupon out of use. Counting by the clock rather than
 * by the status makes this right whether or not anything swept.
 */

export interface StoredCoupon {
  id: string
  code: string
  type: "percent" | "fixed"
  /** Hundredths. Minor units for a fixed coupon, hundredths of a per cent for a percent one. */
  value: number
  currency: string | null
  minimumAmount: number | null
  appliesToNodeIds: readonly string[]
  startsAt: Date | null
  endsAt: Date | null
  maxRedemptions: number | null
  active: boolean
}

export interface CouponWithUse {
  coupon: StoredCoupon
  /** Redeemed plus unexpired holds, as at the moment it was asked. */
  redemptions: number
}

const COLUMNS = {
  id: true,
  code: true,
  type: true,
  value: true,
  currency: true,
  minimumAmount: true,
  appliesToNodeIds: true,
  startsAt: true,
  endsAt: true,
  maxRedemptions: true,
  active: true,
} as const

export const couponRepository = {
  /**
   * The coupon a customer typed, with how many times it has been used.
   *
   * Null when the project has no such code. Being inactive or out of date is
   * not nothing — those are refusals the pricing engine makes, with words for
   * the customer — so a row that exists comes back whatever state it is in.
   *
   * ## Case
   *
   * docs/database.md calls a code "unique per project, case-insensitive", and
   * matching is insensitive here accordingly. The uniqueness is not: Postgres
   * compares `@@unique([projectId, code])` byte for byte, so SAVE10 and
   * save10 can both exist and an insensitive search finds two. The oldest
   * wins, which at least makes the answer the same every time it is asked.
   * The write path does not exist yet, and when it does it should store codes
   * folded so the constraint means what the documentation says.
   */
  async findForQuote(projectId: string, code: string): Promise<CouponWithUse | null> {
    const trimmed = code.trim()
    if (trimmed === "") return null

    const coupon = await prisma.coupon.findFirst({
      where: { projectId, code: { equals: trimmed, mode: "insensitive" } },
      orderBy: { createdAt: "asc" },
      select: COLUMNS,
    })

    if (coupon === null) return null

    const redemptions = await prisma.couponRedemption.count({
      where: {
        couponId: coupon.id,
        OR: [{ status: "redeemed" }, { status: "held", heldUntil: { gt: new Date() } }],
      },
    })

    return { coupon, redemptions }
  },
}
