import "server-only"

import { notificationRepository, type TenantContext } from "@checkout-studio/database"

/**
 * Marking notices read.
 *
 * By id rather than by "everything up to now". A panel knows exactly which
 * notices it put on the screen, and a cutoff would quietly swallow one that
 * arrived while somebody was reading — the one case where being told twice is
 * no help, because there is nothing left to be told by.
 *
 * What comes back is how many moved and what is left unread. The count that
 * matters to whoever asked is the second one: it is what the badge becomes,
 * and sending it here saves the panel a second request for the thing the
 * first request just changed.
 *
 * ## Why the two counts can disagree
 *
 * Marking four and being told two means two had already been read somewhere
 * else — another tab, another device. That is ordinary rather than an error,
 * and it is information a bare success would have thrown away.
 */

export interface ReadOutcome {
  /** How many were unread and now are not. */
  read: number
  /** What is left unread afterwards, which is what a badge shows. */
  unread: number
}

export async function markNotificationsRead(
  tenant: TenantContext,
  ids: readonly string[],
): Promise<ReadOutcome> {
  const read = await notificationRepository.markRead(tenant.userId, ids)

  /*
   * Counted after, and not derived by subtraction. A notice that arrived
   * between the two is then included, which is the answer a badge wants —
   * subtracting would report the count as it was before the request.
   */
  const unread = await notificationRepository.countUnread(tenant.userId)

  return { read, unread }
}
