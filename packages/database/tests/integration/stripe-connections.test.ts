import { beforeEach, describe, expect, it } from "vitest"

import { stripeConnectionRepository } from "../../src"
import { projectRepository } from "../../src/repositories/project"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * A project's connected Stripe account.
 *
 * Most of these are about reconnecting, because that is where a careless
 * write shows: a merchant moving to another Stripe account must not end up
 * with the old account's capabilities beside the new account's id, which is
 * a project that reads as able to charge because something else could.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")
const LATER = new Date("2026-07-01T09:00:00.000Z")

let counter = 0

async function aProject(): Promise<{ userId: string; projectId: string }> {
  counter += 1
  const tenant = await createTenant()
  const project = await projectRepository.create(tenant, {
    name: "P",
    slug: `p-${String(Date.now())}-${String(counter)}`,
  })

  return { userId: tenant.userId, projectId: project.id }
}

const ACCOUNT = {
  stripeAccountId: "acct_1",
  chargesEnabled: true,
  payoutsEnabled: true,
  detailsSubmitted: true,
  defaultCurrency: "gbp",
  country: "GB",
  capabilities: { card_payments: "active" },
  requirements: { currently_due: [] },
}

beforeEach(truncateAll)

describe("connecting", () => {
  it("records the account and what it can do", async () => {
    const tenant = await aProject()

    const stored = await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    expect(stored).toMatchObject({
      stripeAccountId: "acct_1",
      chargesEnabled: true,
      defaultCurrency: "gbp",
      country: "GB",
      status: "active",
    })
    expect(stored.capabilities).toStrictEqual({ card_payments: "active" })
  })

  it("stores no key of any kind", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    const row = await prisma.stripeConnection.findFirst({ where: { projectId: tenant.projectId } })

    expect(JSON.stringify(row)).not.toContain("sk_")
    expect(JSON.stringify(row)).not.toContain("rt_")
  })

  it("times it", async () => {
    const tenant = await aProject()

    const stored = await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    expect(stored.connectedAt).toEqual(NOW)
    expect(stored.lastSyncedAt).toEqual(NOW)
  })
})

describe("connecting again", () => {
  it("replaces rather than adding a second", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await stripeConnectionRepository.connect(
      tenant,
      { ...ACCOUNT, stripeAccountId: "acct_2" },
      LATER,
    )

    const rows = await prisma.stripeConnection.findMany({
      where: { projectId: tenant.projectId },
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.stripeAccountId).toBe("acct_2")
  })

  it("does not keep the old account's capabilities beside the new account's id", async () => {
    /*
     * The write that matters. An update naming only the changed fields
     * would leave a project reading as able to charge because a different
     * account could.
     */
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    const stored = await stripeConnectionRepository.connect(
      tenant,
      {
        stripeAccountId: "acct_2",
        chargesEnabled: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        defaultCurrency: null,
        country: null,
        capabilities: {},
        requirements: { currently_due: ["business_profile.url"] },
      },
      LATER,
    )

    expect(stored).toMatchObject({
      stripeAccountId: "acct_2",
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      defaultCurrency: null,
      country: null,
    })
    expect(stored.capabilities).toStrictEqual({})
    expect(stored.requirements).toStrictEqual({ currently_due: ["business_profile.url"] })
  })

  it("keeps when the project first connected, which reconnecting does not change", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    const stored = await stripeConnectionRepository.connect(tenant, ACCOUNT, LATER)

    expect(stored.connectedAt).toEqual(NOW)
    expect(stored.lastSyncedAt).toEqual(LATER)
  })

  it("brings a revoked connection back, which is what reconnecting is for", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await prisma.stripeConnection.update({
      where: { projectId: tenant.projectId },
      data: { status: "revoked" },
    })

    const stored = await stripeConnectionRepository.connect(tenant, ACCOUNT, LATER)

    expect(stored.status).toBe("active")
  })
})

describe("reading one back", () => {
  it("finds the project's own", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    expect((await stripeConnectionRepository.find(tenant))?.stripeAccountId).toBe("acct_1")
  })

  it("is nothing for a project that never connected", async () => {
    const tenant = await aProject()

    expect(await stripeConnectionRepository.find(tenant)).toBeNull()
  })

  it("is nothing for somebody else's project", async () => {
    const mine = await aProject()
    const stranger = await createTenant()
    await stripeConnectionRepository.connect(mine, ACCOUNT, NOW)

    expect(
      await stripeConnectionRepository.find({
        userId: stranger.userId,
        projectId: mine.projectId,
      }),
    ).toBeNull()
  })

  it("keeps two projects' connections apart", async () => {
    const first = await aProject()
    const second = await aProject()

    await stripeConnectionRepository.connect(first, ACCOUNT, NOW)
    await stripeConnectionRepository.connect(second, { ...ACCOUNT, stripeAccountId: "acct_2" }, NOW)

    expect((await stripeConnectionRepository.find(first))?.stripeAccountId).toBe("acct_1")
    expect((await stripeConnectionRepository.find(second))?.stripeAccountId).toBe("acct_2")
  })
})

describe("the connection a checkout charges against", () => {
  it("is found without a user, because a customer has none", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    const found = await stripeConnectionRepository.findForCheckout(tenant.projectId)

    expect(found?.stripeAccountId).toBe("acct_1")
  })

  it("is nothing for a project that never connected", async () => {
    const tenant = await aProject()

    expect(await stripeConnectionRepository.findForCheckout(tenant.projectId)).toBeNull()
  })

  it("is nothing once the merchant has taken the account back", async () => {
    /*
     * The row survives a disconnection, because orders taken through it
     * still reference the account. A checkout must not go on charging
     * against one.
     */
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await prisma.stripeConnection.update({
      where: { projectId: tenant.projectId },
      data: { status: "revoked" },
    })

    expect(await stripeConnectionRepository.findForCheckout(tenant.projectId)).toBeNull()
  })

  it("carries whether the account can actually charge", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, { ...ACCOUNT, chargesEnabled: false }, NOW)

    expect(
      (await stripeConnectionRepository.findForCheckout(tenant.projectId))?.chargesEnabled,
    ).toBe(false)
  })
})
