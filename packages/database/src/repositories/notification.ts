import "server-only"

import { type Prisma, prisma } from "../client"

/**
 * The half of a notice that is not an email.
 *
 * stripe-integration.md § Disputes asks for the merchant to be "notified
 * immediately (email + in-app)". The email half is sent by the dispute
 * handler; this is where the other half is kept.
 *
 * It is also what database.md's single-column trade-off relies on. One
 * `disputeStatus` cannot hold two disputes, so a second dispute raised after
 * a first was settled leaves the row carrying the first one's outcome — and
 * the merchant is told about the new one here rather than by the column.
 *
 * ## Nothing here is about payments
 *
 * Disputes are the first caller and not the only one in prospect: a plan
 * threshold crossed, a domain verified, a publish that failed. So the row
 * records what happened and who it is for, and the rendering lives wherever
 * the notice is shown — which is also what keeps English out of the database.
 *
 * ## Not scoped to a tenant
 *
 * `userId` is the whole of the scope, and it is an argument rather than a
 * `TenantContext` because the first caller is a webhook handler, which has no
 * tenant. The same reason `recordDispute` and `findDisputeNotice` take what
 * they are keyed on. Reads will scope to the recipient, which is the only
 * claim a notice has.
 */

/**
 * What happened.
 *
 * A union here against a text column there, the way `DisputeStatus` mirrors
 * the schema's enum — an enum would make every new kind a migration, which is
 * a high price for a column nothing joins on. Adding one means adding it
 * here, which is the point: the list is what tells whoever renders a notice
 * what they have to handle.
 */
export type NotificationKind = "order.disputed"

export interface NewNotification {
  /** Who the notice is for. A notice has no other claim on anybody. */
  userId: string
  kind: NotificationKind
  /** What it is about, so whoever shows it can link to the thing. */
  entityType?: string
  entityId?: string
  /** Which project it happened under, where that means anything. */
  projectId?: string
  /** The few facts the rendered notice needs. Never anything secret. */
  metadata?: Prisma.InputJsonValue
}

export const notificationRepository = {
  /**
   * Records a notice.
   *
   * Throws if the write fails, as `auditRepository.record` does and for the
   * same reason: this package has no logger, so a caller for whom a failed
   * notice must not fail the thing being announced handles it where there is
   * somewhere to report it.
   */
  async create(notice: NewNotification): Promise<string> {
    const created = await prisma.notification.create({
      data: {
        userId: notice.userId,
        kind: notice.kind,
        ...(notice.entityType === undefined ? {} : { entityType: notice.entityType }),
        ...(notice.entityId === undefined ? {} : { entityId: notice.entityId }),
        ...(notice.projectId === undefined ? {} : { projectId: notice.projectId }),
        ...(notice.metadata === undefined ? {} : { metadata: notice.metadata }),
      },
      select: { id: true },
    })

    return created.id
  },
}
