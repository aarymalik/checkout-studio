import "server-only"

import { prisma } from "../client"
import { requireProject, type TenantContext } from "../tenant"

/**
 * The hostnames a project serves its checkouts from.
 *
 * A hostname is globally unique, which is not a tenancy rule but a fact
 * about DNS: two projects cannot both be example.com, and the database
 * says so rather than leaving it to whoever adds one second.
 *
 * ## Verified is not the same as added
 *
 * Adding a hostname records an intention. Until the DNS says so it serves
 * nothing — `publishedRepository.findByHostAndSlug` asks for `verified`,
 * so an unverified domain is a row and not a route.
 */

export interface StoredDomain {
  id: string
  hostname: string
  verificationToken: string
  verified: boolean
  sslStatus: "pending" | "issued" | "failed"
  isPrimary: boolean
  createdAt: Date
}

const COLUMNS = {
  id: true,
  hostname: true,
  verificationToken: true,
  verified: true,
  sslStatus: true,
  isPrimary: true,
  createdAt: true,
} as const

const ownedBy = (tenant: TenantContext) => ({
  project: { userId: tenant.userId, deletedAt: null },
})

export const domainRepository = {
  async list(tenant: TenantContext): Promise<readonly StoredDomain[]> {
    const projectId = requireProject(tenant, "Domain")

    return prisma.domain.findMany({
      where: { projectId, ...ownedBy(tenant) },
      orderBy: { createdAt: "asc" },
      select: COLUMNS,
    })
  },

  async countFor(tenant: TenantContext): Promise<number> {
    const projectId = requireProject(tenant, "Domain")

    return prisma.domain.count({ where: { projectId, ...ownedBy(tenant) } })
  },

  async findById(tenant: TenantContext, id: string): Promise<StoredDomain | null> {
    return prisma.domain.findFirst({ where: { id, ...ownedBy(tenant) }, select: COLUMNS })
  },

  /**
   * Adds a hostname. Null when somebody already has it.
   *
   * The unique constraint is what decides, rather than a read followed by
   * a write: two projects adding the same hostname at once would both see
   * it free.
   */
  async add(
    tenant: TenantContext,
    input: { hostname: string; verificationToken: string },
  ): Promise<StoredDomain | null> {
    const projectId = requireProject(tenant, "Domain")

    try {
      return await prisma.domain.create({
        data: { projectId, hostname: input.hostname, verificationToken: input.verificationToken },
        select: COLUMNS,
      })
    } catch {
      return null
    }
  },

  /** Records that the DNS said what it should. */
  async markVerified(tenant: TenantContext, id: string): Promise<boolean> {
    const { count } = await prisma.domain.updateMany({
      where: { id, ...ownedBy(tenant) },
      data: { verified: true },
    })

    return count === 1
  },

  /**
   * Records where certificate provisioning got to.
   *
   * Separate from verification because they fail separately: DNS can be
   * right while a certificate is still being issued, and a merchant
   * staring at a blank page deserves to know which of the two they are
   * waiting on.
   */
  async setSslStatus(
    tenant: TenantContext,
    id: string,
    sslStatus: "pending" | "issued" | "failed",
  ): Promise<boolean> {
    const { count } = await prisma.domain.updateMany({
      where: { id, ...ownedBy(tenant) },
      data: { sslStatus },
    })

    return count === 1
  },

  async remove(tenant: TenantContext, id: string): Promise<boolean> {
    const { count } = await prisma.domain.deleteMany({ where: { id, ...ownedBy(tenant) } })

    return count === 1
  },
}
