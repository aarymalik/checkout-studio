import { beforeEach, describe, expect, it } from "vitest"

import { couponRepository } from "../../src"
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

const later = (): Date => new Date(Date.now() + 600_000)
const earlier = (): Date => new Date(Date.now() - 600_000)

beforeEach(async () => {
  await truncateAll()
  projectId = await aProject()
  otherProjectId = await aProject()
})

describe("finding a code", () => {
  it("finds one this project defined", async () => {
    await addCoupon(projectId, "SAVE10", { value: 2500, minimumAmount: 5000 })

    const found = await couponRepository.findForQuote(projectId, "SAVE10")

    expect(found?.coupon.code).toBe("SAVE10")
    expect(found?.coupon.value).toBe(2500)
    expect(found?.coupon.minimumAmount).toBe(5000)
    expect(found?.redemptions).toBe(0)
  })

  it("does not find another project's code", async () => {
    await addCoupon(otherProjectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "SAVE10")).toBeNull()
  })

  it("finds the same code in each project that has one", async () => {
    await addCoupon(projectId, "SAVE10", { value: 1000 })
    await addCoupon(otherProjectId, "SAVE10", { value: 9000 })

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.coupon.value).toBe(1000)
    expect((await couponRepository.findForQuote(otherProjectId, "SAVE10"))?.coupon.value).toBe(9000)
  })

  it("returns nothing for a code nobody defined", async () => {
    expect(await couponRepository.findForQuote(projectId, "NOPE")).toBeNull()
  })

  it("matches whatever case the customer typed", async () => {
    await addCoupon(projectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "save10")).not.toBeNull()
    expect(await couponRepository.findForQuote(projectId, "SaVe10")).not.toBeNull()
  })

  it("gives the oldest of two codes that differ only in case", async () => {
    /*
     * Postgres compares the unique constraint byte for byte, so both rows
     * are allowed to exist while the documentation calls a code unique
     * case-insensitively. An insensitive search then finds two. Which one
     * comes back matters less than it being the same one every time.
     */
    await addCoupon(projectId, "SAVE10", { value: 1000 })
    await addCoupon(projectId, "save10", { value: 9000 })

    const first = await couponRepository.findForQuote(projectId, "Save10")
    const again = await couponRepository.findForQuote(projectId, "SAVE10")

    expect(first?.coupon.value).toBe(1000)
    expect(again?.coupon.value).toBe(1000)
  })

  it("ignores the spaces around a pasted code", async () => {
    await addCoupon(projectId, "SAVE10")

    expect(await couponRepository.findForQuote(projectId, "  SAVE10 ")).not.toBeNull()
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

    expect(await couponRepository.findForQuote(projectId, "")).toBeNull()
    expect(await couponRepository.findForQuote(projectId, "   ")).toBeNull()
    expect(await couponRepository.findForQuote(projectId, "SAVE10")).not.toBeNull()
  })

  it("returns a coupon that cannot be used, because refusing it is not its job", async () => {
    await addCoupon(projectId, "OLD", { active: false, endsAt: earlier() })

    const found = await couponRepository.findForQuote(projectId, "OLD")

    expect(found?.coupon.active).toBe(false)
    expect(found?.coupon.endsAt).toBeInstanceOf(Date)
  })

  it("carries the products a coupon names, and an empty list when it names none", async () => {
    await addCoupon(projectId, "SOME", { appliesToNodeIds: ["p1", "p2"] })
    await addCoupon(projectId, "ALL")

    expect(
      (await couponRepository.findForQuote(projectId, "SOME"))?.coupon.appliesToNodeIds,
    ).toEqual(["p1", "p2"])
    expect(
      (await couponRepository.findForQuote(projectId, "ALL"))?.coupon.appliesToNodeIds,
    ).toEqual([])
  })
})

describe("counting what has been used", () => {
  it("counts a redemption that went through", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "redeemed", earlier())

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.redemptions).toBe(1)
  })

  it("counts a hold somebody is still inside", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "held", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.redemptions).toBe(1)
  })

  it("does not count a hold that has run out, whether or not anything swept it", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "held", earlier())

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.redemptions).toBe(0)
  })

  it("does not count one that was released", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "released", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.redemptions).toBe(0)
  })

  it("adds the live holds to the redemptions", async () => {
    const id = await addCoupon(projectId, "SAVE10")
    await redeem(id, "redeemed", earlier())
    await redeem(id, "redeemed", earlier())
    await redeem(id, "held", later())
    await redeem(id, "held", earlier())
    await redeem(id, "released", later())

    expect((await couponRepository.findForQuote(projectId, "SAVE10"))?.redemptions).toBe(3)
  })

  it("counts only this coupon's redemptions", async () => {
    const mine = await addCoupon(projectId, "MINE")
    const theirs = await addCoupon(projectId, "THEIRS")
    await redeem(theirs, "redeemed", earlier())
    await redeem(theirs, "redeemed", earlier())
    await redeem(mine, "redeemed", earlier())

    expect((await couponRepository.findForQuote(projectId, "MINE"))?.redemptions).toBe(1)
  })
})
