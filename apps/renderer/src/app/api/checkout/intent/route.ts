import { createIntent, recomputeQuote } from "@checkout-studio/api"
import { rateLimit } from "@checkout-studio/cache"
import {
  checkoutSessionRepository,
  couponRepository,
  stripeConnectionRepository,
} from "@checkout-studio/database"
import { logger } from "@checkout-studio/observability"
import { checkSubmission } from "@checkout-studio/plugin-core-forms/renderer"
import type { Quote, Selections } from "@checkout-studio/types"

import { getEnv } from "../../../../env"
import { resolveRevisionToPrice } from "../../../../published"
import { selectionsIn } from "../selections"

/**
 * Turning a quote into something a customer can pay.
 *
 * The whole payment path runs in this one request, and the order of it is
 * the point rather than an implementation detail:
 *
 * ```
 * resolve the revision        what the customer is looking at
 * resolve the session         which attempt this is, and what signed the quote
 * check the connection        whether this merchant can take money at all
 * recompute the quote         is it ours, alive, and still true
 * hold the coupon             after recomputing, before charging
 * create the intent           on the merchant's account, for the quote's total
 * record what was quoted      the only copy a webhook will ever find
 * ```
 *
 * ## Where the coupon hold sits, and why exactly there
 *
 * After the recomputation, so a quote that has drifted never takes a
 * redemption on its way to being refused. Before the intent, so nobody is
 * charged for a discount that turns out to be gone.
 *
 * If the intent then fails, the hold is left standing and expires in half an
 * hour. That is the designed behaviour and not a leak: the alternative is
 * releasing a redemption the customer may be about to retry into, and the
 * spec already says an abandoned basket holds one for at most thirty
 * minutes.
 *
 * ## Why the connection is checked before Stripe is called
 *
 * A merchant who connected and never finished onboarding has a row and
 * cannot take money. Asking Stripe would get the same answer more slowly and
 * phrased as their problem rather than the merchant's.
 *
 * ## The browser gets a client secret and nothing else
 *
 * Not the intent, not the amount, not the account. It already knows the
 * total — it is holding the quote.
 */
export const dynamic = "force-dynamic"

/** Per IP. A customer pays once; a retry or two is ordinary, a hundred is not. */
const LIMIT = 30
const WINDOW_SECONDS = 60 * 60

interface Body {
  pageId?: unknown
  sessionId?: unknown
  quote?: unknown
  selections?: unknown
  fields?: unknown
}

/**
 * The non-payment fields the customer filled in, or null if the body is
 * malformed.
 *
 * Absent is not malformed: a checkout with no fields on it collects none,
 * and an empty record is then checked against a document that asks for
 * nothing and passes. A checkout that does ask fails the check rather than
 * this, which is what puts the field names in the answer.
 */
function fieldsIn(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return {}
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null

  return value as Record<string, unknown>
}

/** Why a payment cannot be started, in words a customer can read. */
const REFUSALS = {
  session: "Your basket has expired. Please refresh and try again.",
  unavailable: "This checkout cannot take payments right now.",
  signature: "Something went wrong with your basket. Please refresh and try again.",
  expired: "Your basket has been waiting a while. Please refresh to see the latest prices.",
  drift: "The price has changed. Please refresh to see the latest.",
  unpriceable: "This checkout cannot be priced right now. Please refresh and try again.",
  coupon: "That discount code has just been used up. Please refresh and try again.",
  stripe: "We could not start your payment. Please try again.",
} as const

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"
}

function refuse(code: keyof typeof REFUSALS): Response {
  return Response.json({ problem: { code, message: REFUSALS[code] } }, { status: 409 })
}

export async function POST(request: Request): Promise<Response> {
  let body: Body

  try {
    body = (await request.json()) as Body
  } catch {
    return Response.json({ error: "A payment request has to be JSON." }, { status: 400 })
  }

  const pageId = typeof body.pageId === "string" ? body.pageId : ""
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
  const selections = selectionsIn(body.selections)
  const presented = body.quote
  const fields = fieldsIn(body.fields)

  if (
    pageId === "" ||
    sessionId === "" ||
    selections === null ||
    fields === null ||
    typeof presented !== "object"
  ) {
    return Response.json({ error: "A payment needs a basket and a quote." }, { status: 400 })
  }

  const limit = await rateLimit({
    scope: "checkout.intent",
    subject: clientIp(request),
    limit: LIMIT,
    windowSeconds: WINDOW_SECONDS,
  })

  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests. Try again shortly." },
      { status: 429, headers: { "retry-after": String(limit.retryAfter) } },
    )
  }

  const revision = await resolveRevisionToPrice(pageId)

  if (revision === null) {
    return Response.json({ error: "This checkout is no longer available." }, { status: 404 })
  }

  const now = new Date()

  /*
   * No session, no payment. Unlike quoting, this cannot open one: the quote
   * was signed against a session, and a new one could not verify it.
   */
  const session = await checkoutSessionRepository.find(sessionId, {
    pageId: revision.pageId,
    revisionId: revision.revisionId,
    now,
  })

  if (session === null) return refuse("session")

  const connection = await stripeConnectionRepository.findForCheckout(revision.projectId)

  if (connection === null || !connection.chargesEnabled) {
    logger.warn("checkout.intent.not_payable", {
      projectId: revision.projectId,
      connected: connection !== null,
    })

    return refuse("unavailable")
  }

  const code = selections.couponCode?.trim() ?? ""
  const coupon =
    code === "" ? null : await couponRepository.findForQuote(revision.projectId, code, now)

  const checked = recomputeQuote({
    presented: presented as Quote,
    selections: selections as Selections,
    schema: revision.document,
    coupon,
    identity: { sessionId: session.id, revisionId: revision.revisionId },
    secret: getEnv().QUOTE_SIGNING_SECRET,
    now,
  })

  if (!checked.ok) {
    /*
     * A signature that does not verify is the one worth watching.
     * error-handling.md puts a quote altered in transit in the critical
     * class; the others are a customer who left a tab open.
     */
    logger[checked.reason === "signature" ? "error" : "info"]("checkout.intent.refused", {
      reason: checked.reason,
      sessionId: session.id,
      ...(checked.detail === null ? {} : { detail: checked.detail }),
    })

    return refuse(checked.reason)
  }

  /*
   * What the customer filled in, checked against the page's own published
   * document by the same rules the submissions route applies: which fields
   * existed, which were required, which were conditional. The browser
   * checked them too, so a failure here is a stale tab or a request
   * somebody assembled — and either way the merchant would be left with an
   * order they cannot fulfil.
   *
   * Before the coupon hold and before Stripe, so a refusal costs nothing.
   * Stored before the intent rather than after it, because a crash in
   * between would lose the evidence for a payment that did happen, and
   * § Disputes needs it years later.
   */
  const submission = checkSubmission(revision.document, fields)

  if (Object.keys(submission.errors).length > 0) {
    /*
     * Names only. docs/security.md: field content is not logged, and an
     * address in a log line would outlive the retention the financial
     * record gives it.
     */
    logger.info("checkout.intent.fields_refused", {
      sessionId: session.id,
      fields: Object.keys(submission.errors),
    })

    return Response.json({ errors: submission.errors }, { status: 422 })
  }

  await checkoutSessionRepository.recordFields(session.id, submission.values)

  if (coupon !== null) {
    const held = await couponRepository.hold({
      couponId: coupon.coupon.id,
      checkoutSessionId: session.id,
      now,
    })

    if (held === null) return refuse("coupon")
  }

  const intent = await createIntent(
    {
      quote: checked.quote,
      account: connection.stripeAccountId,
      pageId: revision.pageId,
      revisionId: revision.revisionId,
    },
    getEnv().STRIPE_SECRET_KEY,
  )

  if (!intent.ok) {
    logger.error("checkout.intent.create_failed", {
      sessionId: session.id,
      status: intent.status,
      ...(intent.code === null ? {} : { code: intent.code }),
    })

    return refuse("stripe")
  }

  /*
   * Written after the intent exists, because it is the intent's id that
   * makes the record findable. The webhook that says this payment succeeded
   * arrives with Stripe's figures and none of ours; the quote frozen here is
   * what its amount is checked against and what the order's lines are built
   * from.
   */
  await checkoutSessionRepository.recordIntent(session.id, intent.value.id, checked.quote)

  return Response.json({ clientSecret: intent.value.clientSecret })
}
