import { completeConnect, type ConnectRefusal } from "@checkout-studio/api"
import { rateLimit } from "@checkout-studio/cache"
import { logger, truncateIp } from "@checkout-studio/observability"

import { getEnv } from "../../../../../env"

/**
 * Where Stripe sends a merchant back.
 *
 * ## A redirect, not JSON
 *
 * Stripe sends the browser here, not a `fetch`. Whatever this answers is
 * what the merchant looks at, so it answers with somewhere to be — the
 * dashboard, carrying a word about what happened. The authorize route next
 * door does the opposite for the same reason: its caller is a button.
 *
 * ## No session is required, and that is not an oversight
 *
 * The state is the proof. It was minted for one user and one project, is
 * signed, single-use and ten minutes old at most, and the browser arriving
 * here may have been away at Stripe long enough for a session cookie to
 * have gone. Turning a merchant away at the end of a successful
 * authorization because their session expired would lose the connection and
 * leave them to start again for no reason. The page they land on asks them
 * to sign in if it needs to.
 *
 * ## The browser is told one thing and the log another
 *
 * Four different checks can fail, and a merchant needs to know which — the
 * dashboard says "you cancelled" or "that link has expired". What it never
 * says is anything about *our* checks: whether a state was unknown, spent,
 * expired or wrongly signed are four facts somebody probing this would like,
 * and they are all the same word here. The distinction goes to the log.
 */
export const dynamic = "force-dynamic"

/** Per IP. A merchant arrives here once; anything else is somebody guessing. */
const LIMIT = 30
const WINDOW_SECONDS = 60 * 60

/** What the dashboard is told, which is never which check failed. */
const OUTCOMES: Readonly<Record<ConnectRefusal, string>> = {
  state: "expired",
  "no-code": "cancelled",
  exchange: "expired",
  account: "failed",
}

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"
}

function backTo(outcome: string, projectId: string | null): Response {
  const url = new URL("/dashboard", getEnv().APP_URL)

  url.searchParams.set("stripe", outcome)
  if (projectId !== null) url.searchParams.set("project", projectId)

  /*
   * 303 rather than 302. The merchant arrived by a GET and is going to
   * another GET, and `See Other` is the status that says so without leaving
   * a browser to decide what to do with the method.
   */
  return Response.redirect(url.toString(), 303)
}

export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams

  const state = query.get("state") ?? ""

  const limit = await rateLimit({
    scope: "stripe.connect.callback",
    subject: clientIp(request),
    limit: LIMIT,
    windowSeconds: WINDOW_SECONDS,
  })

  if (!limit.allowed) return backTo("failed", null)

  const env = getEnv()

  let result

  try {
    result = await completeConnect(
      { state, code: query.get("code") },
      {
        stateSecret: env.STRIPE_CONNECT_STATE_SECRET,
        secretKey: env.STRIPE_SECRET_KEY,
        now: new Date(),
      },
    )
  } catch (error) {
    /*
     * Stripe was unreachable or answered a 5xx. The merchant gets somewhere
     * to be rather than a stack trace, and the error is recorded as the
     * infrastructure problem it is rather than as their mistake.
     */
    logger.error("stripe.connect.callback.unreachable", {}, error)

    return backTo("failed", null)
  }

  if (!result.ok) {
    /*
     * A state that did not verify is the one worth watching. The others are
     * ordinary — a merchant pressing cancel, a link opened twice — and a
     * failed state is either a stale tab or somebody trying callbacks.
     */
    const event =
      result.reason === "state"
        ? "stripe.connect.callback.state_rejected"
        : "stripe.connect.callback.refused"

    logger[result.reason === "state" ? "warn" : "info"](event, {
      reason: result.reason,
      ip: truncateIp(clientIp(request)),
      ...(result.projectId === null ? {} : { projectId: result.projectId }),
      ...(result.detail === null ? {} : { detail: result.detail }),
    })

    return backTo(OUTCOMES[result.reason], result.projectId)
  }

  logger.info("stripe.connect.callback.connected", {
    projectId: result.projectId,
    chargesEnabled: result.chargesEnabled,
  })

  /*
   * An account that connected and cannot charge yet is the ordinary end of
   * a first-time onboarding, not a failure. Saying so is what sends the
   * merchant back to Stripe to finish rather than leaving them to wonder
   * why their checkout takes nothing.
   */
  return backTo(result.chargesEnabled ? "connected" : "incomplete", result.projectId)
}
