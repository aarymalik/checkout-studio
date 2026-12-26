import { authenticate, listNotifications, route } from "@checkout-studio/api"

/**
 * What has happened that somebody should know about.
 *
 * The in-app half of what the dispute handler writes, and of whatever writes
 * one next. There is no project in the path because a notice is addressed to
 * a person: a notice about a project is still theirs, so the signed-in
 * account is the whole of the claim and there is no second thing to check.
 *
 * ## The count is not the length of the list
 *
 * Both come back, because they answer different questions and the list is
 * capped. Fifty-one unread notices would otherwise show as fifty for ever,
 * and a badge is the one part of this a merchant sees without opening
 * anything.
 *
 * ## Read and unread together
 *
 * `readAt` says which is which. A list of only the unread would drop a notice
 * the moment somebody looked at it, which is the opposite of what a list is
 * for.
 */

export const GET = route(
  {
    authenticate,
    /*
     * Sized for a badge that refreshes while somebody works, not for a poll
     * every second. Two queries behind it, both on an index, so the cost is
     * small — but it is per signed-in account and this is the request a
     * dashboard makes most often.
     */
    rateLimit: { scope: "notifications.list", limit: 600, windowSeconds: 60 * 60 },
  },
  async ({ userId }) => listNotifications({ userId }),
)
