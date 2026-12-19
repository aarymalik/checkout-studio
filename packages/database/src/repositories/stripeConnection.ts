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
   * Brings every connection for an account up to date with Stripe.
   *
   * What `account.updated` is for, and what step 2 of Phase 13 was waiting
   * on. A merchant who finishes onboarding, loses a capability, or has
   * requirements added changes nothing at our end until somebody looks.
   *
   * Every connection, because one Stripe account may serve several
   * projects, and a merchant whose second checkout still believed it could
   * not charge would be a bug nobody could explain.
   *
   * `status` is not touched. A connection a merchant revoked stays revoked
   * however healthy the account behind it looks; resurrecting one from a
   * capability refresh would reconnect something that was deliberately
   * disconnected. `connectedAt` is not touched either — it records when the
   * project first had an account, which this does not change.
   *
   * Answers how many rows it changed, which is how a caller can tell a sync
   * that found nothing from one that worked.
   */
  async syncAccount(facts: ConnectionFacts, now: Date): Promise<number> {
    const updated = await prisma.stripeConnection.updateMany({
      where: { stripeAccountId: facts.stripeAccountId },
      data: {
        chargesEnabled: facts.chargesEnabled,
        payoutsEnabled: facts.payoutsEnabled,
        detailsSubmitted: facts.detailsSubmitted,
        defaultCurrency: facts.defaultCurrency,
        country: facts.country,
        capabilities: facts.capabilities as object,
        requirements: facts.requirements as object,
        lastSyncedAt: now,
      },
    })

    return updated.count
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

  /**
   * The projects a Stripe account is connected to.
   *
   * Step 4 of docs/stripe-integration.md § Verification Pipeline: an
   * `event.account` that maps to nothing is acknowledged and ignored, since
   * a non-2xx would make Stripe retry for three days an event for a merchant
   * we will never recognize.
   *
   * ## An account does not name one project
   *
   * The spec says "a project" and `stripeAccountId` is indexed rather than
   * unique, which is the schema being right: a merchant with three checkouts
   * connects the same Stripe account to all three, and refusing that would
   * make them open three Stripe accounts to sell three things. So this
   * answers every project, and payment events route by the page and revision
   * in the intent's metadata rather than by the account. What the account
   * settles is only whether we know the merchant at all.
   *
   * ## A revoked connection still counts
   *
   * This asks who an account belongs to, not what it may do. A refund or a
   * dispute on an order taken before a merchant disconnected arrives after
   * the connection is revoked, and an endpoint that answered "unknown
   * account" would drop it. `findForCheckout` next door asks the other
   * question — may this project charge — and excludes revoked connections
   * for exactly that reason.
   *
   * A deleted project is excluded, because there is nothing left to record
   * anything against.
   *
   * Ordered by when each connected, so a log reads the same way twice.
   */
  async projectsForAccount(stripeAccountId: string): Promise<string[]> {
    const rows = await prisma.stripeConnection.findMany({
      where: { stripeAccountId, project: { deletedAt: null } },
      select: { projectId: true },
      orderBy: { connectedAt: "asc" },
    })

    return rows.map((row) => row.projectId)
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
