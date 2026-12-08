import { projectRepository, type TenantContext } from "@checkout-studio/database"

import { authorizeUrl, connectRedirectUri } from "./authorize"
import { issueState } from "./state"

/**
 * Starting a Connect authorization.
 *
 * ## The ownership check is the whole security of this
 *
 * The state token says which project a connection belongs to, and the
 * callback trusts it — that is what a signed, single-use token is for. So
 * the moment to establish that the project is this merchant's is here,
 * before a state naming it exists.
 *
 * Without it the flow is an invitation: ask for a state naming somebody
 * else's project, authorize with your own Stripe account, and their
 * checkouts take money into it. The callback cannot catch that, because by
 * then the token is exactly as valid as an honest one.
 *
 * `projectRepository.findById` is scoped to the owner, so a project that is
 * not theirs reads as one that is not there — and null here is the same
 * answer as for a project that genuinely does not exist, which is the right
 * one for both.
 */

export interface ConnectStart {
  /** Where to send the merchant. */
  url: string
}

export interface ConnectStartOptions {
  clientId: string
  stateSecret: string
  /** This application's own origin, which the callback comes back to. */
  appUrl: string
}

export async function startConnect(
  tenant: TenantContext & { projectId: string },
  options: ConnectStartOptions,
): Promise<ConnectStart | null> {
  const project = await projectRepository.findById(tenant, tenant.projectId)

  if (project === null) return null

  const state = await issueState(
    { projectId: tenant.projectId, userId: tenant.userId },
    options.stateSecret,
  )

  return {
    url: authorizeUrl({
      clientId: options.clientId,
      state,
      redirectUri: connectRedirectUri(options.appUrl),
    }),
  }
}
