import "server-only"

import { prisma } from "../client"
import { requireProject, type TenantContext } from "../tenant"

/**
 * A project's connected Stripe account.
 *
 * The schema's own comment says it: never stores a secret key. What is kept
 * is an account id, which appears in Stripe's dashboard and in every webhook
 * payload and grants nothing to whoever reads it. Connect Standard with
 * direct charges is what makes that enough — the platform's key and a
 * `Stripe-Account` header do the work a merchant's key would otherwise.
 *
 * ## One per project, replaced rather than added to
 *
 * `projectId` is unique, so connecting again is an upsert. A merchant moving
 * a project from one Stripe account to another is an ordinary thing to do —
 * a new company, a test account they connected first by mistake — and it has
 * to replace what is there rather than fail or leave two.
 *
 * What it must not do is quietly keep the old account's capabilities beside
 * the new account's id, which is a project that reads as able to charge
 * because a different account could.
 */

export interface StoredStripeConnection {
  stripeAccountId: string
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  defaultCurrency: string | null
  country: string | null
  capabilities: unknown
  requirements: unknown
  status: "active" | "revoked"
  connectedAt: Date
  lastSyncedAt: Date
}

export interface ConnectionFacts {
  stripeAccountId: string
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  defaultCurrency: string | null
  country: string | null
  capabilities: Record<string, unknown>
  requirements: Record<string, unknown>
}

const COLUMNS = {
  stripeAccountId: true,
  chargesEnabled: true,
  payoutsEnabled: true,
  detailsSubmitted: true,
  defaultCurrency: true,
  country: true,
  capabilities: true,
  requirements: true,
  status: true,
  connectedAt: true,
  lastSyncedAt: true,
} as const

export const stripeConnectionRepository = {
  /**
   * Records a connection, replacing whatever was there.
   *
   * Every field is written on both paths. An update that named only the
   * changed ones would leave the previous account's capabilities beside the
   * new one's id the first time a merchant reconnected elsewhere.
   *
   * `status` is set back to active deliberately: reconnecting is how a
   * merchant undoes a disconnection, and a row left revoked would be a
   * project that had connected and still could not charge.
   */
  async connect(
    tenant: TenantContext,
    facts: ConnectionFacts,
    now: Date,
  ): Promise<StoredStripeConnection> {
    const projectId = requireProject(tenant, "StripeConnection")

    const written = {
      stripeAccountId: facts.stripeAccountId,
      chargesEnabled: facts.chargesEnabled,
      payoutsEnabled: facts.payoutsEnabled,
      detailsSubmitted: facts.detailsSubmitted,
      defaultCurrency: facts.defaultCurrency,
      country: facts.country,
      capabilities: facts.capabilities as object,
      requirements: facts.requirements as object,
      status: "active" as const,
      lastSyncedAt: now,
    }

    return prisma.stripeConnection.upsert({
      where: { projectId },
      create: { projectId, ...written, connectedAt: now },
      /*
       * `connectedAt` is not updated. It records when this project first had
       * a Stripe account, which is a fact about the merchant's history that
       * reconnecting does not change.
       */
      update: written,
      select: COLUMNS,
    })
  },

  /**
   * The connection a checkout charges against, or null.
   *
   * Not tenant-scoped, like the published pages and the coupons it sits
   * beside. A customer paying has no account, and the project id comes off
   * the published revision the renderer already resolved rather than off
   * the request.
   *
   * A revoked connection answers null. The row survives a disconnection
   * because the orders taken through it still reference the account, and a
   * checkout must not go on charging against one a merchant has taken back.
   */
  async findForCheckout(projectId: string): Promise<StoredStripeConnection | null> {
    return prisma.stripeConnection.findFirst({
      where: { projectId, status: "active", project: { deletedAt: null } },
      select: COLUMNS,
    })
  },

  /** The project's connection, or null. Scoped to the owner. */
  async find(tenant: TenantContext): Promise<StoredStripeConnection | null> {
    const projectId = requireProject(tenant, "StripeConnection")

    return prisma.stripeConnection.findFirst({
      where: { projectId, project: { userId: tenant.userId, deletedAt: null } },
      select: COLUMNS,
    })
  },
}
