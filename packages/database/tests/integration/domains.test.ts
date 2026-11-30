import { beforeEach, describe, expect, it } from "vitest"

import { domainRepository, TenantScopeError } from "../../src"
import type { TenantContext } from "../../src"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * The hostnames a project serves from.
 *
 * Every method here is scoped to the owner, and the service above calls
 * them after proving ownership once — so these are the tests that reach
 * the scoping itself. A repository guarantee that only holds because of
 * what its caller happens to do first is not a guarantee.
 */

let tenant: TenantContext & { userId: string; projectId: string }
let counter = 0

async function aProject(userId: string): Promise<string> {
  counter += 1

  const project = await prisma.project.create({
    data: { userId, name: "Test", slug: `test-${String(Date.now())}-${String(counter)}` },
  })

  return project.id
}

function hostname(): string {
  counter += 1

  return `shop-${String(Date.now())}-${String(counter)}.example`
}

async function add(scope: TenantContext, host = hostname()): Promise<string> {
  const domain = await domainRepository.add(scope, {
    hostname: host,
    verificationToken: `token-${String(counter)}`,
  })

  if (domain === null) throw new Error("the fixture did not add a domain")

  return domain.id
}

beforeEach(async () => {
  await truncateAll()

  const created = await createTenant()

  tenant = { ...created, projectId: await aProject(created.userId) }
})

describe("what a caller may touch", () => {
  it("will not verify another owner's domain", async () => {
    const stranger = await createTenant()
    const theirs = { ...stranger, projectId: await aProject(stranger.userId) }
    const id = await add(theirs)

    /*
     * The service checks ownership before it calls this, so nothing above
     * can reach the scoping here — and a guarantee that holds only
     * because of what its caller happens to do first is not one.
     */
    expect(await domainRepository.markVerified(tenant, id)).toBe(false)
    expect((await prisma.domain.findFirstOrThrow({ where: { id } })).verified).toBe(false)
  })

  it("will not move another owner's certificate status", async () => {
    const stranger = await createTenant()
    const theirs = { ...stranger, projectId: await aProject(stranger.userId) }
    const id = await add(theirs)

    expect(await domainRepository.setSslStatus(tenant, id, "issued")).toBe(false)
    expect((await prisma.domain.findFirstOrThrow({ where: { id } })).sslStatus).toBe("pending")
  })

  it("will not remove another owner's", async () => {
    const stranger = await createTenant()
    const theirs = { ...stranger, projectId: await aProject(stranger.userId) }
    const id = await add(theirs)

    expect(await domainRepository.remove(tenant, id)).toBe(false)
    expect(await prisma.domain.count()).toBe(1)
  })

  it("does not see another owner's in a listing or a count", async () => {
    const stranger = await createTenant()
    const theirs = { ...stranger, projectId: await aProject(stranger.userId) }

    await add(theirs)
    await add(tenant)

    expect(await domainRepository.list(tenant)).toHaveLength(1)
    expect(await domainRepository.countFor(tenant)).toBe(1)
  })

  it("sees nothing through a context naming somebody else's project", async () => {
    const stranger = await createTenant()
    const theirProject = await aProject(stranger.userId)

    await add({ ...stranger, projectId: theirProject })

    /*
     * The project id comes from the caller's own context, so filtering on
     * it alone trusts the caller to have named their own. This is the
     * case that separates the two filters — and the one a listing scoped
     * only by project would quietly answer.
     */
    expect(await domainRepository.list({ ...tenant, projectId: theirProject })).toHaveLength(0)
    expect(await domainRepository.countFor({ ...tenant, projectId: theirProject })).toBe(0)
  })

  it("refuses to run at all without a project", async () => {
    await expect(domainRepository.list({ userId: tenant.userId })).rejects.toBeInstanceOf(
      TenantScopeError,
    )
  })
})

describe("a hostname nobody else may take", () => {
  it("is refused for a second project rather than duplicated", async () => {
    const host = hostname()
    const stranger = await createTenant()
    const theirs = { ...stranger, projectId: await aProject(stranger.userId) }

    await add(tenant, host)

    /*
     * Not a tenancy rule but a fact about DNS: two projects cannot both
     * be example.com, and the unique constraint says so rather than
     * leaving it to whoever adds one second.
     */
    expect(
      await domainRepository.add(theirs, { hostname: host, verificationToken: "t" }),
    ).toBeNull()
    expect(await prisma.domain.count()).toBe(1)
  })
})
