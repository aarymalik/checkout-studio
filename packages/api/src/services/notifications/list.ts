import "server-only"

import { notificationRepository, type TenantContext } from "@checkout-studio/database"
import type { StoredNotification } from "@checkout-studio/database"

/**
 * What one person has been told.
 *
 * Two questions in one answer, because they are not the same question. The
 * list is capped at a screenful; the count is not, and a badge built from the
 * length of a capped list would read fifty for ever once somebody had
 * fifty-one unread.
 *
 * Asked together rather than in two requests. A dashboard wants both on every
 * page, and two round trips for one panel is a round trip nobody needs.
 *
 * Scoped to the signed-in account and nothing else. A notice is addressed to
 * a person — one about a project is still theirs — so `userId` is the whole
 * of the claim and there is no second thing to check.
 */

export interface NotificationList {
  notifications: readonly StoredNotification[]
  /** How many have not been read, counted past the end of the list. */
  unread: number
}

export async function listNotifications(tenant: TenantContext): Promise<NotificationList> {
  /*
   * Together, because neither waits on the other. Inside one request this is
   * the difference between one trip to the database and two.
   */
  const [notifications, unread] = await Promise.all([
    notificationRepository.listFor(tenant.userId),
    notificationRepository.countUnread(tenant.userId),
  ])

  return { notifications, unread }
}
