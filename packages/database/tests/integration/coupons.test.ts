import { beforeEach, describe, expect, it } from "vitest"

import { HOLD_MINUTES, couponRepository } from "../../src"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * Finding the coupon a customer typed.
 *
 * The one repository besides published pages that no user id reaches, so
 * these cover what stands in for ownership: a code found in one project is
 * not found in another, whoever asks.
 *
 * The rules about whether a found coupon may be *used* are not here. They are
 * in the pricing engine, against a plain object, which is what lets them be
 * exhaustive without a database.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

let projectId: string
let otherProjectId: string
let counter = 0

async function aProject(): Promise<string> {
  counter += 1
  const { userId } = await createTenant()

  const project = await prisma.project.create({
    data: { userId, name: "Test", slug: `test-${String(Date.now())}-${String(counter)}` },
  })

  return project.id
}

async function addCoupon(
  project: string,
  code: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const coupon = await prisma.coupon.create({
    data: { projectId: project, code, type: "percent", value: 1000, ...overrides },
  })

  return coupon.id
}

async function redeem(
  couponId: string,
  status: "held" | "redeemed" | "released",
  heldUntil: Date,
): Promise<void> {
  await prisma.couponRedemption.create({ data: { couponId, status, heldUntil } })
}

/*
 * Relative to the clock the repository is given, not to the wall. The two
 * were the same until `findForQuote` took a clock of its own, and a hold
 * ten minutes before a real now is hours after a fixed one.
 */
const later = (): Date => new Date(NOW.getTime() + 600_000)
const earlier = (): Date => new Date(NOW.getTime() - 600_000)

beforeEach(async () => {
  await truncateAll()
  projectId = await aProject()
  otherProjectId = await aProject()
})

describe("finding a code", () => {
  it("finds one this project defined", async () => {
    await addCoupon(projectId, "SAVE10", { value: 2500, minimumAmount: 5000 })

    const found = await couponRepository.findForQuote(projectId, "SAVE10", NOW)

    expect(found?.coupon.code).toBe("SAVE10")
    expect(found?.coupon.value).toBe(2500)
    expect(found?.coupon.minimumAmount).toBe(5000)
    expect(found?.redemptions).toBe(0)
  })

  it("does not find another project's code", async () => {
    await addCoupon(otherProjectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "SAVE10", NOW)).toBeNull()
  })

  it("finds the same code in each project that has one", async () => {
    await addCoupon(projectId, "SAVE10", { value: 1000 })
    await addCoupon(otherProjectId, "SAVE10", { value: 9000 })

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.coupon.value).toBe(1000)
    expect((await couponRepository.findForQuote(otherProjectId, "SAVE10", NOW))?.coupon.value).toBe(
      9000,
    )
  })

  it("returns nothing for a code nobody defined", async () => {
    expect(await couponRepository.findForQuote(projectId, "NOPE", NOW)).toBeNull()
  })

  it("matches whatever case the customer typed", async () => {
    await addCoupon(projectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "save10", NOW)).not.toBeNull()
    expect(await couponRepository.findForQuote(projectId, "SaVe10", NOW)).not.toBeNull()
  })

  it("gives the oldest of two codes that differ only in case", async () => {
    /*
     * Postgres compares the unique constraint byte for byte, so both rows
     * are allowed to exist while the documentation calls a code unique
     * case-insensitively. An insensitive search then finds two. Which one
     * comes back matters less than it being the same one every time.
     *
     * The times are written rather than left to the clock. Prisma fills
     * `createdAt` in milliseconds, and two rows added in the same
     * millisecond make this a question about row order rather than about
     * age — which is the next test.
     *
     * The newer one is written first, so age is the only thing that can
     * produce this answer. Ids are issued in the order rows are made, and
     * ordering by them alone would otherwise look exactly like ordering by
     * age until a coupon arrived from an import.
     */
    await addCoupon(projectId, "save10", { value: 9000, createdAt: later() })
    await addCoupon(projectId, "SAVE10", { value: 1000, createdAt: NOW })

    const first = await couponRepository.findForQuote(projectId, "Save10", NOW)
    const again = await couponRepository.findForQuote(projectId, "SAVE10", NOW)

    expect(first?.coupon.value).toBe(1000)
    expect(again?.coupon.value).toBe(1000)
  })

  it("gives the same one every time when both were added in the same instant", async () => {
    /*
     * Where the guarantee above was actually coming apart. An order with
     * nothing left to compare returns whichever row Postgres reaches first,
     * so this test would pass and fail on the same code until the id was
     * added as a tiebreak.
     */
    const instant = new Date("2026-06-01T00:00:00.000Z")
    const upper = await addCoupon(projectId, "SAVE10", { value: 1000, createdAt: instant })
    const lower = await addCoupon(projectId, "save10", { value: 9000, createdAt: instant })
    const [oldest] = [upper, lower].sort()

    const first = await couponRepository.findForQuote(projectId, "Save10", NOW)
    const again = await couponRepository.findForQuote(projectId, "SAVE10", NOW)

    expect(first?.coupon.id).toBe(oldest)
    expect(again?.coupon.id).toBe(oldest)
  })

  it("ignores the spaces around a pasted code", async () => {
    await addCoupon(projectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "  SAVE10 ", NOW)).not.toBeNull()
  })

  it("refuses an empty code even against a coupon that has one", async () => {
    /*
     * Nothing stops a row holding an empty code — the column has no minimum
     * length and no write path exists yet to impose one. Without the guard
     * above, every customer who submitted a blank field would match it and
     * be given the discount. The guard is what makes a blank answer nothing
     * rather than whatever is in the table.
     */
    await addCoupon(projectId, "")
    await addCoupon(projectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "", NOW)).toBeNull()
    expect(await couponRepository.findForQuote(projectId, "   ", NOW)).toBeNull()
    expect(await couponRepository.findForQuote(projectId, "SAVE10", NOW)).not.toBeNull()
  })

  it("returns a coupon that cannot be used, because refusing it is not its job", async () => {
    await addCoupon(projectId, "OLD", { active: false, endsAt: earlier() })

    const found = await couponRepository.findForQuote(projectId, "OLD", NOW)

    expect(found?.coupon.active).toBe(false)
    expect(found?.coupon.endsAt).toBeInstanceOf(Date)
  })

  it("carries the products a coupon names, and an empty list when it names none", async () => {
    await addCoupon(projectId, "SOME", { appliesToNodeIds: ["p1", "p2"] })
    await addCoupon(projectId, "ALL")

    expect(
      (await couponRepository.findForQuote(projectId, "SOME", NOW))?.coupon.appliesToNodeIds,
    ).toEqual(["p1", "p2"])
    expect(
      (await couponRepository.findForQuote(projectId, "ALL", NOW))?.coupon.appliesToNodeIds,
    ).toEqual([])
  })
})

describe("counting what has been used", () => {
  it("counts a redemption that went through", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "redeemed", earlier())

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(1)
  })

  it("counts a hold somebody is still inside", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "held", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(1)
  })

  it("does not count a hold that has run out, whether or not anything swept it", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "held", earlier())

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(0)
  })

  it("does not count one that was released", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "released", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(0)
  })

  it("adds the live holds to the redemptions", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "redeemed", earlier())
    await redeem(id, "redeemed", earlier())
    await redeem(id, "held", later())
    await redeem(id, "held", earlier())
    await redeem(id, "released", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(3)
  })

  it("counts only this coupon's redemptions", async () => {
    const mine = await addCoupon(projectId, "MINE")
    const theirs = await addCoupon(projectId, "THEIRS")
    await redeem(theirs, "redeemed", earlier())
    await redeem(theirs, "redeemed", earlier())
    await redeem(mine, "redeemed", earlier())

    expect((await couponRepository.findForQuote(projectId, "MINE", NOW))?.redemptions).toBe(1)
  })
})

describe("holding a redemption", () => {
  async function aSession(): Promise<string> {
    const { userId } = await createTenant()
    const project = await prisma.project.create({
      data: { userId, name: "P", slug: `hold-${String(Date.now())}-${String((counter += 1))}` },
    })
    const page = await prisma.page.create({
      data: {
        projectId: project.id,
        title: "Checkout",
        slug: `c-${String(counter)}`,
        draftSchema: { version: "1.0.0", nodes: {} },
      },
    })
    const revision = await prisma.revision.create({
      data: {
        pageId: page.id,
        number: 1,
        kind: "publish",
        schema: {},
        theme: {},
        schemaVersion: "1.0.0",
        rendererVersion: "1.0.0",
        createdBy: "test",
      },
    })
    const session = await prisma.checkoutSession.create({
      data: {
        pageId: page.id,
        revisionId: revision.id,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      },
    })

    return session.id
  }

  it("takes one, and says when it will be released", async () => {
    const couponId = await addCoupon(projectId, "SAVE10", { maxRedemptions: 2 })
    const checkoutSessionId = await aSession()

    const held = await couponRepository.hold({ couponId, checkoutSessionId, now: NOW })

    expect(held?.heldUntil).toEqual(new Date(NOW.getTime() + HOLD_MINUTES * 60_000))
    expect(HOLD_MINUTES).toBe(30)
  })

  it("counts against the limit from then on", async () => {
    const couponId = await addCoupon(projectId, "SAVE10", { maxRedemptions: 2 })
    await couponRepository.hold({ couponId, checkoutSessionId: await aSession(), now: NOW })

    expect((await couponRepository.findForQuote(projectId, "SAVE10", NOW))?.redemptions).toBe(1)
  })

  it("refuses once they are all taken", async () => {
    const couponId = await addCoupon(projectId, "ONE", { maxRedemptions: 1 })
    await couponRepository.hold({ couponId, checkoutSessionId: await aSession(), now: NOW })

    const second = await couponRepository.hold({
      couponId,
      checkoutSessionId: await aSession(),
      now: NOW,
    })

    expect(second).toBeNull()
  })

  it("lets exactly one of two customers take the last one", async () => {
    /*
     * The case the lock exists for. Without it both transactions count the
     * same rows, neither sees the other's insert, and the coupon is spent
     * twice.
     */
    const couponId = await addCoupon(projectId, "ONE", { maxRedemptions: 1 })
    const [first, second] = await Promise.all([aSession(), aSession()])

    const results = await Promise.all([
      couponRepository.hold({ couponId, checkoutSessionId: first, now: NOW }),
      couponRepository.hold({ couponId, checkoutSessionId: second, now: NOW }),
    ])

    expect(results.filter((held) => held !== null)).toHaveLength(1)
    expect(await prisma.couponRedemption.count({ where: { couponId } })).toBe(1)
  })

  it("lets ten customers take five, and no more", async () => {
    const couponId = await addCoupon(projectId, "FIVE", { maxRedemptions: 5 })
    const sessions = await Promise.all(Array.from({ length: 10 }, aSession))

    const results = await Promise.all(
      sessions.map((checkoutSessionId) =>
        couponRepository.hold({ couponId, checkoutSessionId, now: NOW }),
      ),
    )

    expect(results.filter((held) => held !== null)).toHaveLength(5)
  })

  it("gives the same attempt its own hold back, rather than a second", async () => {
    /*
     * An intent is idempotent on its quote, so pressing pay twice makes one
     * intent — and would, without this, have taken two redemptions on the
     * way to it.
     */
    const couponId = await addCoupon(projectId, "ONE", { maxRedemptions: 1 })
    const checkoutSessionId = await aSession()

    const first = await couponRepository.hold({ couponId, checkoutSessionId, now: NOW })
    const again = await couponRepository.hold({ couponId, checkoutSessionId, now: NOW })

    expect(again?.id).toBe(first?.id)
    expect(await prisma.couponRedemption.count({ where: { couponId } })).toBe(1)
  })

  it("restarts the clock on a hold it hands back", async () => {
    const couponId = await addCoupon(projectId, "SAVE10")
    const checkoutSessionId = await aSession()
    await couponRepository.hold({ couponId, checkoutSessionId, now: NOW })

    const later = new Date(NOW.getTime() + 10 * 60_000)
    const again = await couponRepository.hold({ couponId, checkoutSessionId, now: later })

    expect(again?.heldUntil).toEqual(new Date(later.getTime() + HOLD_MINUTES * 60_000))
  })

  it("does not restart the clock on one already redeemed", async () => {
    const couponId = await addCoupon(projectId, "SAVE10")
    const checkoutSessionId = await aSession()
    const held = await couponRepository.hold({ couponId, checkoutSessionId, now: NOW })
    await prisma.couponRedemption.update({
      where: { id: held?.id ?? "" },
      data: { status: "redeemed" },
    })

    const before = await prisma.couponRedemption.findUnique({
      where: { id: held?.id ?? "" },
      select: { heldUntil: true },
    })

    const later = new Date(NOW.getTime() + 10 * 60_000)
    const again = await couponRepository.hold({ couponId, checkoutSessionId, now: later })

    expect(again?.id).toBe(held?.id)
    expect(await prisma.couponRedemption.count({ where: { couponId } })).toBe(1)

    // A payment is not a hold, so there is no clock left to restart.
    const after = await prisma.couponRedemption.findUnique({
      where: { id: held?.id ?? "" },
      select: { heldUntil: true },
    })
    expect(after?.heldUntil).toEqual(before?.heldUntil)
  })

  it("counts a redemption that was paid for, not just the ones being held", async () => {
    /*
     * A coupon whose only redemption went through is spent. Counting holds
     * alone would hand it out again the moment the first customer's hold
     * became a payment.
     */
    const couponId = await addCoupon(projectId, "ONE", { maxRedemptions: 1 })
    const first = await aSession()
    const held = await couponRepository.hold({ couponId, checkoutSessionId: first, now: NOW })
    await prisma.couponRedemption.update({
      where: { id: held?.id ?? "" },
      data: { status: "redeemed" },
    })

    expect(
      await couponRepository.hold({ couponId, checkoutSessionId: await aSession(), now: NOW }),
    ).toBeNull()
  })

  it("takes one that an expired hold left behind", async () => {
    const couponId = await addCoupon(projectId, "ONE", { maxRedemptions: 1 })
    await couponRepository.hold({ couponId, checkoutSessionId: await aSession(), now: NOW })

    // Half an hour later, the abandoned basket no longer holds anything.
    const later = new Date(NOW.getTime() + (HOLD_MINUTES + 1) * 60_000)

    expect(
      await couponRepository.hold({ couponId, checkoutSessionId: await aSession(), now: later }),
    ).not.toBeNull()
  })

  it("is unlimited when the merchant set no limit", async () => {
    const couponId = await addCoupon(projectId, "OPEN")
    const sessions = await Promise.all(Array.from({ length: 6 }, aSession))

    const results = await Promise.all(
      sessions.map((checkoutSessionId) =>
        couponRepository.hold({ couponId, checkoutSessionId, now: NOW }),
      ),
    )

    expect(results.filter((held) => held !== null)).toHaveLength(6)
  })

  it("is nothing for a coupon that does not exist", async () => {
    expect(
      await couponRepository.hold({
        couponId: "cpn_nobody_made",
        checkoutSessionId: await aSession(),
        now: NOW,
      }),
    ).toBeNull()
  })
})
