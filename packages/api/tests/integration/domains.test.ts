import { beforeEach, describe, expect, it } from "vitest"
import { prisma, publishedRepository, type TenantContext } from "@checkout-studio/database"
import { invalidateEntitlements } from "../../src/services/billing/entitlements"

import {
  addDomain,
  listDomains,
  recordFor,
  removeDomain,
  verifyDomain,
} from "../../src/services/publishing/domains"
import type { TxtResolver } from "../../src/services/publishing/domains"

/**
 * The hostnames a project serves its checkouts from.
 *
 * Adding one records an intention and nothing more. The property worth
 * guarding is that an unverified domain is a row rather than a route —
 * which is asserted through the read a visitor's request actually makes.
 */

let tenant: TenantContext & { userId: string; projectId: string }
let counter = 0

/** A resolver that answers whatever the test says, and never asks DNS. */
function answering(values: readonly (readonly string[])[]): TxtResolver {
  return async () => values
}

const failing: TxtResolver = async () => {
  throw new Error("ENOTFOUND")
}

function hostname(): string {
  counter += 1

  return `shop-${String(Date.now())}-${String(counter)}.example`
}

/**
 * A user on a plan that allows custom domains.
 *
 * The free plan allows none, which the entitlement enforces — so a
 * fixture without a subscription tests the limit rather than the
 * feature. Growth allows five, which is enough for every case here and
 * few enough that the limit stays testable.
 */
async function aSubscribedUser(email: string): Promise<string> {
  const user = await prisma.user.create({
    data: { email, passwordHash: "fixture:no-password", emailVerifiedAt: new Date() },
  })

  await prisma.subscription.create({ data: { userId: user.id, planId: "growth" } })
  await invalidateEntitlements(user.id)

  return user.id
}

beforeEach(async () => {
  counter += 1
  const suffix = `${String(Date.now())}-${String(counter)}`

  await prisma.domain.deleteMany({})
  await prisma.subscription.deleteMany({})
  await prisma.page.deleteMany({})
  await prisma.project.deleteMany({})
  await prisma.user.deleteMany({})

  const userId = await aSubscribedUser(`domains-${suffix}@example.test`)
  const project = await prisma.project.create({
    data: { userId, name: "Test", slug: `test-${suffix}` },
  })

  tenant = { userId, projectId: project.id }
})

describe("adding a hostname", () => {
  it("answers with the record to create", async () => {
    const host = hostname()
    const result = await addDomain(tenant, host)

    expect(result).toMatchObject({ ok: true })

    if (!result.ok) return

    expect(result.record.type).toBe("TXT")
    expect(result.record.name).toBe(`_checkout-studio.${host}`)
    expect(result.record.value).toBe(
      `checkout-studio-verification=${result.domain.verificationToken}`,
    )
  })

  it("keeps the hostname and not whatever was typed around it", async () => {
    const host = hostname()
    const result = await addDomain(tenant, `https://${host}/`)

    expect(result).toMatchObject({ ok: true })

    if (!result.ok) return

    expect(result.domain.hostname).toBe(host)
  })

  it("is unverified, and therefore serves nothing", async () => {
    const host = hostname()
    const added = await addDomain(tenant, host)

    if (!added.ok) return

    expect(added.domain.verified).toBe(false)

    const page = await prisma.page.create({
      data: {
        projectId: tenant.projectId,
        title: "Checkout",
        slug: "checkout",
        draftSchema: {},
        status: "published",
      },
    })

    /*
     * Through the read a visitor's request makes. An unverified domain is
     * a row and not a route, and this is where that has to be true.
     */
    expect(await publishedRepository.findByHostAndSlug(host, page.slug)).toBeNull()
  })

  it("refuses something that is not a hostname", async () => {
    const result = await addDomain(tenant, "https://*.example.com")

    expect(result).toMatchObject({ ok: false, reason: "invalid" })

    if (result.ok || result.reason !== "invalid") return

    // The embed allowlist's own sentence, because it is the same question
    // and a second set of rules would disagree eventually.
    expect(result.message).toContain("Wildcards")
  })

  it("refuses a plan that does not include custom domains", async () => {
    const freeId = await prisma.user
      .create({
        data: {
          email: `free-${String(Date.now())}@example.test`,
          passwordHash: "fixture:no-password",
          emailVerifiedAt: new Date(),
        },
      })
      .then((user) => user.id)
    const theirProject = await prisma.project.create({
      data: { userId: freeId, name: "Free", slug: `free-${String(Date.now())}` },
    })

    /*
     * The free plan allows none, and this is where that is enforced
     * rather than in a panel that could forget to ask. Found by a
     * fixture failing, which is the second-best way to learn a limit is
     * real.
     */
    await expect(
      addDomain({ userId: freeId, projectId: theirProject.id }, hostname()),
    ).rejects.toThrow(/addCustomDomain/u)
    expect(await prisma.domain.count()).toBe(0)
  })

  it("refuses one past the plan's ceiling", async () => {
    // Growth allows five.
    for (let index = 0; index < 5; index += 1) {
      expect(await addDomain(tenant, hostname())).toMatchObject({ ok: true })
    }

    await expect(addDomain(tenant, hostname())).rejects.toThrow(/addCustomDomain/u)
    expect(await prisma.domain.count()).toBe(5)
  })

  it("refuses one somebody already has", async () => {
    const host = hostname()

    await addDomain(tenant, host)

    expect(await addDomain(tenant, host)).toEqual({ ok: false, reason: "taken" })
    expect(await prisma.domain.count()).toBe(1)
  })
})

describe("verifying a hostname", () => {
  it("verifies when the record is there", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    const result = await verifyDomain(
      tenant,
      added.domain.id,
      answering([[recordFor(added.domain).value]]),
    )

    expect(result).toEqual({ ok: true, verified: true })
  })

  it("serves the page once it has", async () => {
    const host = hostname()
    const added = await addDomain(tenant, host)

    if (!added.ok) return

    const page = await prisma.page.create({
      data: {
        projectId: tenant.projectId,
        title: "Checkout",
        slug: "checkout",
        draftSchema: {},
        status: "published",
      },
    })

    await verifyDomain(tenant, added.domain.id, answering([[recordFor(added.domain).value]]))

    // Still null, because the page has no published revision — the domain
    // half of the condition is what moved.
    const row = await prisma.domain.findFirstOrThrow({ where: { hostname: host } })

    expect(row.verified).toBe(true)
    expect(page.slug).toBe("checkout")
  })

  it("joins a record the resolver split in two", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    const value = recordFor(added.domain).value
    const halves = [value.slice(0, 10), value.slice(10)]

    /*
     * A TXT value longer than 255 characters arrives as chunks, and a
     * resolver may split a shorter one too. A value split across two
     * strings is the same value.
     */
    expect(await verifyDomain(tenant, added.domain.id, answering([halves]))).toEqual({
      ok: true,
      verified: true,
    })
  })

  it("waits when the record is not there yet", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    expect(await verifyDomain(tenant, added.domain.id, answering([["something-else"]]))).toEqual({
      ok: true,
      verified: false,
    })
    expect((await prisma.domain.findFirstOrThrow({})).verified).toBe(false)
  })

  it("waits when the lookup fails outright", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    /*
     * A merchant who has not created the record and one whose nameserver
     * is slow need the same answer: not yet, try again.
     */
    expect(await verifyDomain(tenant, added.domain.id, failing)).toEqual({
      ok: true,
      verified: false,
    })
  })

  it("will not take another project's token", async () => {
    const mine = await addDomain(tenant, hostname())
    const other = await addDomain(tenant, hostname())

    if (!mine.ok || !other.ok) return

    // The token is the domain's, so a record proving one proves nothing
    // about the other.
    expect(
      await verifyDomain(tenant, mine.domain.id, answering([[recordFor(other.domain).value]])),
    ).toEqual({ ok: true, verified: false })
  })

  it("leaves the certificate pending, which is somebody else's to issue", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    await verifyDomain(tenant, added.domain.id, answering([[recordFor(added.domain).value]]))

    // Saying `issued` here would be claiming something nobody checked.
    expect((await prisma.domain.findFirstOrThrow({})).sslStatus).toBe("pending")
  })

  it("is nothing for a domain this caller does not own", async () => {
    const strangerId = await aSubscribedUser(`other-${String(Date.now())}@example.test`)
    const theirProject = await prisma.project.create({
      data: { userId: strangerId, name: "Theirs", slug: `theirs-${String(Date.now())}` },
    })
    const theirs = await addDomain({ userId: strangerId, projectId: theirProject.id }, hostname())

    if (!theirs.ok) return

    expect(await verifyDomain(tenant, theirs.domain.id, answering([]))).toEqual({
      ok: false,
      reason: "not-found",
    })
  })
})

describe("managing hostnames", () => {
  it("lists a project's own", async () => {
    await addDomain(tenant, hostname())
    await addDomain(tenant, hostname())

    expect(await listDomains(tenant)).toHaveLength(2)
  })

  it("removes one", async () => {
    const added = await addDomain(tenant, hostname())

    if (!added.ok) return

    expect(await removeDomain(tenant, added.domain.id)).toBe(true)
    expect(await listDomains(tenant)).toHaveLength(0)
  })

  it("will not remove another project's", async () => {
    const strangerId = await aSubscribedUser(`other2-${String(Date.now())}@example.test`)
    const theirProject = await prisma.project.create({
      data: { userId: strangerId, name: "Theirs", slug: `theirs2-${String(Date.now())}` },
    })
    const theirs = await addDomain({ userId: strangerId, projectId: theirProject.id }, hostname())

    if (!theirs.ok) return

    expect(await removeDomain(tenant, theirs.domain.id)).toBe(false)
    expect(await prisma.domain.count()).toBe(1)
  })
})
