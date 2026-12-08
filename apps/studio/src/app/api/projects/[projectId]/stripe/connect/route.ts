import { authenticate, route, startConnect } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"

import { getEnv } from "../../../../../../env"

/**
 * Where a merchant begins connecting their Stripe account.
 *
 * Under the project, like domains, because a connection belongs to one and
 * the path is what says which. A project id in a body would be the same
 * claim made somewhere the rest of this application does not look for it.
 *
 * Answers with a URL rather than redirecting. The caller is a button in the
 * dashboard making a `fetch`, and a redirect answered to `fetch` is one the
 * browser follows invisibly and the merchant never sees — the navigation
 * has to be the page's own.
 *
 * stripe-integration.md writes these paths as `/api/v1/stripe/connect/…`.
 * Nothing else in this application is versioned that way, and one route
 * that was would be a convention nobody else follows. Recorded in
 * docs/phases.md.
 */
export const POST = route(
  {
    authenticate,
    /*
     * A merchant connects once, and perhaps again after disconnecting. Each
     * press mints a state token and a Redis record, so this is sized for
     * somebody clicking twice rather than for anything needing headroom.
     */
    rateLimit: { scope: "stripe.connect.authorize", limit: 20, windowSeconds: 60 * 60 },
  },
  async ({ params, userId }) => {
    const projectId = params["projectId"]

    if (projectId === undefined || projectId === "") throw Errors.resource.notFound("Project")

    const env = getEnv()

    const started = await startConnect(
      { userId, projectId },
      {
        clientId: env.STRIPE_CONNECT_CLIENT_ID,
        stateSecret: env.STRIPE_CONNECT_STATE_SECRET,
        appUrl: env.APP_URL,
      },
    )

    /*
     * A project that is not this merchant's reads as one that is not there,
     * which is what the repository's scoping already decided and the right
     * answer for both.
     */
    if (started === null) throw Errors.resource.notFound("Project")

    return { url: started.url }
  },
)
