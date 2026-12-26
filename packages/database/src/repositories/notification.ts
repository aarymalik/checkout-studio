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
 * they are keyed on. The reads scope to the recipient, which is the only
 * claim a notice has — a notice about a project is still addressed to a
 * person, so there is no second thing to check.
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

/** A notice as whoever is showing it reads one. */
export interface StoredNotification {
  id: string
  kind: string
  entityType: string | null
  entityId: string | null
  projectId: string | null
  metadata: Prisma.JsonValue
  /** Null while it is unread. */
  readAt: Date | null
  createdAt: Date
}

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

  /**
   * One person's notices, newest first.
   *
   * No `userId` in what comes back: the caller supplied it, and every row is
   * theirs by construction. A limit rather than a cursor, because a panel
   * shows a screenful and nothing yet asks for the one after it — paging is a
   * field on this call when something does.
   *
   * Read and unread together. Which is which is `readAt`, and a panel that
   * showed only the unread would lose a notice the moment somebody looked at
   * it, which is the opposite of what a list is for.
   */
  async listFor(userId: string, limit = 50): Promise<StoredNotification[]> {
    return prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        kind: true,
        entityType: true,
        entityId: true,
        projectId: true,
        metadata: true,
        readAt: true,
        createdAt: true,
      },
    })
  },

  /**
   * How many they have not read.
   *
   * Its own query rather than a count over the list, because a badge asks for
   * it on every page and the list is capped: fifty unread notices and one
   * more would otherwise show as fifty for ever.
   */
  async countUnread(userId: string): Promise<number> {
    return prisma.notification.count({ where: { userId, readAt: null } })
  },

  /**
   * Marks notices read, and answers how many moved.
   *
   * The recipient is in the `WHERE` rather than checked first, so an id
   * belonging to somebody else moves nothing and says nothing about whether
   * it exists. One statement, so two panels open at once cannot interleave a
   * check and a write.
   *
   * Already-read notices are left alone, which is why `readAt` is null in the
   * `WHERE` as well. Re-reading one would otherwise restamp it, and when it
   * was *first* read is the only thing that timestamp is for.
   *
   * The count is what moved, not what was asked about. A panel that marked
   * four and is told two can tell that something had already been read
   * elsewhere, which a bare success could not.
   */
  async markRead(userId: string, ids: readonly string[]): Promise<number> {
    const { count } = await prisma.notification.updateMany({
      where: { userId, readAt: null, id: { in: [...ids] } },
      data: { readAt: new Date() },
    })

    return count
  },
}
