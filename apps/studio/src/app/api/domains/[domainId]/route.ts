import { authenticate, removeDomain, route } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"

/**
 * Taking a hostname off a project.
 *
 * Addressed by the domain's own id, as the spec has it: a merchant
 * removing one is acting on the domain, and which project it belongs to
 * is something the row knows.
 *
 * Nothing is done to the DNS. The record a merchant created is theirs,
 * and a product that reached into somebody's zone to tidy up after
 * itself would be a product nobody should give that access to.
 */
export const DELETE = route(
  {
    authenticate,
    rateLimit: { scope: "domains.remove", limit: 60, windowSeconds: 60 * 60 },
  },
  async ({ params, userId }) => {
    const domainId = params["domainId"]

    if (domainId === undefined || domainId === "") throw Errors.resource.notFound("Domain")

    if (!(await removeDomain({ userId }, domainId))) throw Errors.resource.notFound("Domain")

    return { removed: true }
  },
)
