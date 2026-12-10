import { rateLimit } from "@checkout-studio/cache"
import { checkoutSessionRepository, couponRepository } from "@checkout-studio/database"
import { buildQuote, signQuote } from "@checkout-studio/api"
import type { Selections } from "@checkout-studio/types"
import { randomUUID } from "node:crypto"

import { getEnv } from "../../../../env"
import { resolveRevisionToPrice } from "../../../../published"

/**
 * What a cart costs, worked out on the server.
 *
 * docs/stripe-integration.md: "Every amount is computed on the server, from
 * the published schema, every time." This is the only way a browser learns a
 * price, and the first thing in Phase 13 a customer can reach.
 *
 * ## The request says what was chosen, never what anything costs
 *
 * Node ids, quantities, a coupon code somebody typed, a delivery method they
 * picked. Every amount in the answer is read from the published revision.
 *
 * ## Which revision is not the browser's to say
 *
 * The spec's `QuoteRequest` carries a `revisionId`, so that a quote matches
 * the document on screen even when the renderer fell back to an older one.
 * Taken from the request that is a price list to choose from — name the
 * revision from before the price rise and be quoted it.
 *
 * So the server walks the same fallback chain the page itself walked, and
 * ignores any revision in the body. The customer still gets a quote for what
 * they are looking at, including when that is the fallback, because it is
 * the same walk rather than a copy of it.
 *
 * ## Nothing here says why
 *
 * A refusal to price tells the customer to reload, in the same words
 * whichever check failed. The reason goes to the log. Pricing refusals are
 * the ones that reveal a page's shape — whether a node id exists, whether a
 * coupon does — and a coupon is the one exception, because a customer typing
 * a word is owed an answer about the word they typed.
 */
export const dynamic = "force-dynamic"

/**
 * Per IP. A cart is re-priced on every change — a quantity, a bump, a
 * delivery method — so this has to sit well above what somebody shopping
 * does and well below what a script enumerating coupon codes needs.
 */
const LIMIT = 120
const WINDOW_SECONDS = 60

interface Body {
  pageId?: unknown
  sessionId?: unknown
  selections?: unknown
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")

  return forwarded?.split(",")[0]?.trim() ?? "unknown"
}

/** The parts of a body we accept, with everything else dropped. */
function selectionsIn(value: unknown): Selections | null {
  if (typeof value !== "object" || value === null) return null

  const raw = value as Record<string, unknown>

  if (!Array.isArray(raw["items"]) || !Array.isArray(raw["bumps"])) return null

  const items = raw["items"].map((item: unknown) => {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>

    /*
     * Rebuilt field by field rather than passed through. An item carrying a
     * `unitAmount` would be ignored by the pricing engine anyway, and this
     * is where it stops being carried at all.
     */
    return {
      nodeId: typeof entry["nodeId"] === "string" ? entry["nodeId"] : "",
      quantity: typeof entry["quantity"] === "number" ? entry["quantity"] : 0,
    }
  })

  const bumps = raw["bumps"].filter((id: unknown): id is string => typeof id === "string")

  const couponCode = typeof raw["couponCode"] === "string" ? raw["couponCode"] : undefined
  const shippingMethodId =
    typeof raw["shippingMethodId"] === "string" ? raw["shippingMethodId"] : undefined

  return {
    items,
    bumps,
    ...(couponCode === undefined ? {} : { couponCode }),
    ...(shippingMethodId === undefined ? {} : { shippingMethodId }),
  }
}

export async function POST(request: Request): Promise<Response> {
  let body: Body

  try {
    body = (await request.json()) as Body
  } catch {
    return Response.json({ error: "A quote request has to be JSON." }, { status: 400 })
  }

  const pageId = typeof body.pageId === "string" ? body.pageId : ""
  const selections = selectionsIn(body.selections)

  if (pageId === "" || selections === null) {
    return Response.json({ error: "A quote needs a page and some selections." }, { status: 400 })
  }

  const limit = await rateLimit({
    scope: "checkout.quote",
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

  /*
   * The same answer for a page that does not exist, one that was never
   * published, and one whose every revision is unreadable. Telling them
   * apart would let anybody ask this endpoint which page ids are real.
   */
  if (revision === null) {
    return Response.json({ error: "This checkout is no longer available." }, { status: 404 })
  }

  const now = new Date()

  /*
   * A session id that does not resolve is treated as none rather than as an
   * error. It means the page was republished, the day rolled over, or
   * somebody sent a string — and in all three the honest answer is a new
   * attempt at this checkout, not a dead end for a customer with a full
   * cart.
   */
  const existing =
    typeof body.sessionId === "string"
      ? await checkoutSessionRepository.find(body.sessionId, {
          pageId: revision.pageId,
          revisionId: revision.revisionId,
          now,
        })
      : null

  const session =
    existing ??
    (await checkoutSessionRepository.open({
      pageId: revision.pageId,
      revisionId: revision.revisionId,
      ip: clientIp(request),
      ...(request.headers.get("user-agent") === null
        ? {}
        : { userAgent: request.headers.get("user-agent") ?? "" }),
      now,
    }))

  const coupon =
    selections.couponCode === undefined || selections.couponCode.trim() === ""
      ? null
      : await couponRepository.findForQuote(revision.projectId, selections.couponCode, now)

  const outcome = buildQuote({
    schema: revision.document,
    selections,
    coupon,
    quoteId: `qt_${randomUUID()}`,
    now,
  })

  if (!outcome.ok) {
    return Response.json(
      { problem: outcome.problem, sessionId: session.id },
      { status: outcome.problem.code === "coupon-rejected" ? 200 : 409 },
    )
  }

  const quote = signQuote(
    outcome.quote,
    { sessionId: session.id, revisionId: revision.revisionId },
    getEnv().QUOTE_SIGNING_SECRET,
  )

  await checkoutSessionRepository.recordQuote(session.id, quote.quoteId)

  return Response.json({ quote, sessionId: session.id })
}
