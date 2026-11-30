import { authenticate, route, verifyDomain } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"

/**
 * Asking the DNS whether a domain is this merchant's yet.
 *
 * A `POST` because it changes something when it succeeds — the domain
 * becomes verified and starts serving. Pressing it when the record is not
 * there yet is not a failure: that is the ordinary case on the first
 * attempt, and answering with an error would teach somebody that the
 * normal path is broken.
 *
 * So the answer is always a 200 saying what the DNS said, and a merchant
 * presses it again in a minute.
 */
export const POST = route(
  {
    authenticate,
    /*
     * Generous, because a merchant waiting on DNS will press this
     * repeatedly and should not be punished for it. Each press is one
     * lookup against a resolver that caches.
     */
    rateLimit: { scope: "domains.verify", limit: 120, windowSeconds: 60 * 60 },
  },
  async ({ params, userId }) => {
    const domainId = params["domainId"]

    if (domainId === undefined || domainId === "") throw Errors.resource.notFound("Domain")

    const result = await verifyDomain({ userId }, domainId)

    if (!result.ok) throw Errors.resource.notFound("Domain")

    return { verified: result.verified }
  },
)
