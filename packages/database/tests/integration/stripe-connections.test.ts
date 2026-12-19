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

describe("finding the projects an account belongs to", () => {
  it("answers the project that connected it", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    expect(await stripeConnectionRepository.projectsForAccount("acct_1")).toEqual([
      tenant.projectId,
    ])
  })

  it("answers every project when one account serves several", async () => {
    /*
     * A merchant with three checkouts connects one Stripe account to all
     * three. Refusing that would make them open three Stripe accounts to
     * sell three things.
     *
     * The later connection is written first, so the answer can only be in
     * the asked-for order if it was asked for. Rows come back in whatever
     * order the database finds them otherwise, which is insertion order
     * until a plan changes and then quietly is not.
     */
    const earlier = await aProject()
    const later = await aProject()
    await stripeConnectionRepository.connect(later, ACCOUNT, LATER)
    await stripeConnectionRepository.connect(earlier, ACCOUNT, NOW)

    expect(await stripeConnectionRepository.projectsForAccount("acct_1")).toEqual([
      earlier.projectId,
      later.projectId,
    ])
  })

  it("answers nothing for an account nobody connected", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    expect(await stripeConnectionRepository.projectsForAccount("acct_stranger")).toEqual([])
  })

  it("still answers for a connection that was revoked", async () => {
    /*
     * This asks who an account belongs to, not what it may do. A refund or a
     * dispute on an order taken before a merchant disconnected arrives after
     * the connection is revoked, and an endpoint that called it an unknown
     * account would drop it.
     */
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await prisma.stripeConnection.update({
      where: { projectId: tenant.projectId },
      data: { status: "revoked" },
    })

    expect(await stripeConnectionRepository.projectsForAccount("acct_1")).toEqual([
      tenant.projectId,
    ])
  })

  it("leaves out a project in the trash", async () => {
    // There is nothing left to record anything against.
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await projectRepository.softDelete(tenant, tenant.projectId)

    expect(await stripeConnectionRepository.projectsForAccount("acct_1")).toEqual([])
  })

  it("keeps two accounts apart", async () => {
    const first = await aProject()
    const second = await aProject()
    await stripeConnectionRepository.connect(first, ACCOUNT, NOW)
    await stripeConnectionRepository.connect(second, { ...ACCOUNT, stripeAccountId: "acct_2" }, NOW)

    expect(await stripeConnectionRepository.projectsForAccount("acct_2")).toEqual([
      second.projectId,
    ])
  })
})

describe("syncing an account", () => {
  const CURRENT = {
    ...ACCOUNT,
    chargesEnabled: false,
    payoutsEnabled: false,
    detailsSubmitted: false,
    defaultCurrency: "usd",
    country: "US",
    capabilities: { card_payments: "pending" },
    requirements: { currently_due: ["individual.id_number"] },
  }

  it("brings a connection up to date with Stripe", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    await stripeConnectionRepository.syncAccount(CURRENT, LATER)

    const stored = await stripeConnectionRepository.find(tenant)

    expect(stored).toMatchObject({
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      defaultCurrency: "usd",
      country: "US",
      lastSyncedAt: LATER,
    })
    expect(stored?.requirements).toStrictEqual({ currently_due: ["individual.id_number"] })
  })

  it("brings every project the account serves up to date", async () => {
    // A merchant whose second checkout still believed it could not charge
    // would be a bug nobody could explain.
    const first = await aProject()
    const second = await aProject()
    await stripeConnectionRepository.connect(first, { ...ACCOUNT, chargesEnabled: false }, NOW)
    await stripeConnectionRepository.connect(second, { ...ACCOUNT, chargesEnabled: false }, NOW)

    const changed = await stripeConnectionRepository.syncAccount(ACCOUNT, LATER)

    expect(changed).toBe(2)
    expect((await stripeConnectionRepository.find(second))?.chargesEnabled).toBe(true)
  })

  it("leaves a revoked connection revoked", async () => {
    /*
     * A connection a merchant took back stays taken back however healthy the
     * account behind it looks. Resurrecting one from a capability refresh
     * would reconnect something that was deliberately disconnected.
     */
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)
    await prisma.stripeConnection.update({
      where: { projectId: tenant.projectId },
      data: { status: "revoked" },
    })

    await stripeConnectionRepository.syncAccount(ACCOUNT, LATER)

    expect((await stripeConnectionRepository.find(tenant))?.status).toBe("revoked")
  })

  it("does not rewrite when the project first had an account", async () => {
    const tenant = await aProject()
    await stripeConnectionRepository.connect(tenant, ACCOUNT, NOW)

    await stripeConnectionRepository.syncAccount(ACCOUNT, LATER)

    expect((await stripeConnectionRepository.find(tenant))?.connectedAt).toEqual(NOW)
  })

  it("touches no other account", async () => {
    const mine = await aProject()
    const theirs = await aProject()
    await stripeConnectionRepository.connect(mine, ACCOUNT, NOW)
    await stripeConnectionRepository.connect(
      theirs,
      { ...ACCOUNT, stripeAccountId: "acct_2", chargesEnabled: false },
      NOW,
    )

    await stripeConnectionRepository.syncAccount(ACCOUNT, LATER)

    expect((await stripeConnectionRepository.find(theirs))?.chargesEnabled).toBe(false)
  })

  it("says it changed nothing for an account nobody connected", async () => {
    expect(
      await stripeConnectionRepository.syncAccount(
        { ...ACCOUNT, stripeAccountId: "acct_x" },
        LATER,
      ),
    ).toBe(0)
  })
})
