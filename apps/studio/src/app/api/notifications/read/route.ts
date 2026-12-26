import { authenticate, markNotificationsRead, route } from "@checkout-studio/api"
import { z } from "zod"

/**
 * Marking notices read.
 *
 * A sub-resource with a verb, as `/orders/{id}/refund` is, because it is
 * something done rather than something fetched. No project in the path and no
 * owner to check: a notice is addressed to a person, and the repository puts
 * the signed-in account in the `WHERE`, so an id belonging to somebody else
 * moves nothing and reveals nothing about whether it exists.
 *
 * Answers `{ read, unread }`. The second is what the badge becomes, counted
 * after the write, which saves the panel a second request for the thing this
 * one just changed.
 */

const body = z.object({
  /**
   * Which ones. At least one, because marking nothing read is a request
   * nobody means to make — the same reason the refund route refuses a zero.
   *
   * Capped because the list it comes from is: a panel is served fifty notices
   * and can never have more than fifty to mark. The ceiling is what keeps an
   * unbounded `IN` out of the database rather than a limit anybody will meet.
   */
  ids: z.array(z.string().min(1)).min(1).max(100),
})

export const POST = route(
  {
    authenticate,
    body,
    /*
     * Higher than a person clicking, because a panel marks as it scrolls and
     * a merchant working through a morning's notices will mark in batches.
     * Still per signed-in account, which is what a stolen session runs into.
     */
    rateLimit: { scope: "notifications.read", limit: 300, windowSeconds: 60 * 60 },
  },
  async ({ body: asked, userId }) => markNotificationsRead({ userId }, asked.ids),
)
