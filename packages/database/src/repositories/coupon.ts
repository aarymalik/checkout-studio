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
 *
 * The clock is the caller's, as `hold`'s is. Two notions of now inside one
 * repository is how a count and the thing it is counted against come to
 * disagree, and the first symptom would be a coupon that is used up
 * according to one query and available according to the other.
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

/**
 * How long a redemption is held before it is released.
 *
 * docs/stripe-integration.md: "a customer who abandons after applying a
 * coupon holds a redemption for at most 30 minutes, and never consumes one".
 * Long enough to finish paying, short enough that an abandoned basket does
 * not keep a limited coupon out of circulation for the afternoon.
 */
export const HOLD_MINUTES = 30

export interface HeldRedemption {
  id: string
  heldUntil: Date
}

export interface HoldInput {
  couponId: string
  /** Which attempt at a checkout this hold belongs to. */
  checkoutSessionId: string
  now: Date
}

export const couponRepository = {
  /**
   * Takes one of a coupon's redemptions, or finds there are none left.
   *
   * ## Why a transaction is not enough on its own
   *
   * Two customers presenting the last redemption would both count one
   * remaining and both insert: Postgres's default isolation lets two
   * transactions read the same rows and neither see the other's write. The
   * count is only authoritative if nothing can change underneath it, so the
   * coupon's own row is locked first and every other hold for that coupon
   * waits behind it.
   *
   * The lock is on the coupon rather than on the redemptions because the
   * thing being protected is the count, and rows that do not exist yet
   * cannot be locked.
   *
   * ## It is idempotent per attempt
   *
   * An intent is idempotent on its quote, so a customer pressing pay twice
   * gets one intent — and would, without this, have taken two redemptions on
   * the way to it. A session that already holds this coupon keeps the hold
   * it has, with its clock restarted, rather than taking another.
   *
   * Null means there are none left. The caller prices the cart again without
   * the coupon rather than charging for a discount nobody can have.
   */
  async hold(input: HoldInput): Promise<HeldRedemption | null> {
    return prisma.$transaction(async (tx) => {
      /*
       * `FOR UPDATE` is the whole of the correctness here. Everything below
       * is a count and an insert, and both are only true while nothing else
       * is counting the same rows.
       */
      const locked = await tx.$queryRaw<{ maxRedemptions: number | null }[]>`
        SELECT "maxRedemptions" FROM "Coupon" WHERE id = ${input.couponId} FOR UPDATE
      `

      const coupon = locked[0]
      if (coupon === undefined) return null

      const heldUntil = new Date(input.now.getTime() + HOLD_MINUTES * 60_000)

      const existing = await tx.couponRedemption.findFirst({
        where: {
          couponId: input.couponId,
          checkoutSessionId: input.checkoutSessionId,
          status: { in: ["held", "redeemed"] },
        },
        select: { id: true, status: true },
      })

      if (existing !== null) {
        /*
         * Already redeemed means the payment went through; its clock is not
         * restarted, because it is no longer a hold.
         */
        if (existing.status === "redeemed") {
          return { id: existing.id, heldUntil: input.now }
        }

        const refreshed = await tx.couponRedemption.update({
          where: { id: existing.id },
          data: { heldUntil },
          select: { id: true, heldUntil: true },
        })

        return refreshed
      }

      if (coupon.maxRedemptions !== null) {
        const taken = await tx.couponRedemption.count({
          where: {
            couponId: input.couponId,
            OR: [{ status: "redeemed" }, { status: "held", heldUntil: { gt: input.now } }],
          },
        })

        if (taken >= coupon.maxRedemptions) return null
      }

      return tx.couponRedemption.create({
        data: {
          couponId: input.couponId,
          checkoutSessionId: input.checkoutSessionId,
          status: "held",
          heldUntil,
        },
        select: { id: true, heldUntil: true },
      })
    })
  },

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
  async findForQuote(projectId: string, code: string, now: Date): Promise<CouponWithUse | null> {
    const trimmed = code.trim()
    if (trimmed === "") return null

    /*
     * The id breaks the tie, and it has to. `createdAt` is filled by Prisma
     * from the system clock in milliseconds, so two coupons added in the
     * same millisecond carry the same one — and an order with nothing left
     * to compare returns whichever row Postgres reaches first, which is not
     * the same row every time. That is the whole of the guarantee below.
     */
    const coupon = await prisma.coupon.findFirst({
      where: { projectId, code: { equals: trimmed, mode: "insensitive" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: COLUMNS,
    })

    if (coupon === null) return null

    const redemptions = await prisma.couponRedemption.count({
      where: {
        couponId: coupon.id,
        OR: [{ status: "redeemed" }, { status: "held", heldUntil: { gt: now } }],
      },
    })

    return { coupon, redemptions }
  },
}
