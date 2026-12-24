import "server-only"

import { prisma } from "../client"
import type { Prisma } from "../client"

/**
 * One customer's attempt at one checkout.
 *
 * docs/database.md: "Issued by the server on the first quote request and
 * returned in its response." The browser sends it back on every later
 * request, which is what ties a sequence of quotes to one person at one page
 * — and what stops a quote signed for somebody else being presented as
 * theirs.
 *
 * ## Not tenant-scoped, like published pages and coupons
 *
 * A customer has no account. What stands in for ownership is the page and
 * the revision, and the caller takes both off the published revision it
 * already resolved rather than off the request.
 *
 * ## An id alone proves nothing
 *
 * `find` is given the page and revision it is supposed to belong to and
 * answers null unless they match. A session id is a bearer token in the
 * sense that holding one is the whole claim, so the claim is checked against
 * something the browser did not choose: a session opened on one page cannot
 * be spent on another, and one opened before a republish cannot be carried
 * into the revision that replaced it.
 *
 * Null for every reason — no such row, wrong page, wrong revision, closed,
 * expired. Telling them apart would tell an unauthenticated caller which
 * session ids exist.
 */

/**
 * How long an attempt at a checkout stays open.
 *
 * Long enough to leave a tab and come back after lunch, which people do, and
 * short enough that a row does not outlive the revision it is bound to by
 * much. A quote inside it lives fifteen minutes and a coupon hold thirty, so
 * this is the outer envelope rather than anything a customer waits on.
 */
export const CHECKOUT_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000

export interface OpenCheckoutSession {
  pageId: string
  revisionId: string
  /** Dispute evidence, per database.md. Absent when the caller cannot see it. */
  ip?: string
  userAgent?: string
  now: Date
}

export interface StoredCheckoutSession {
  id: string
  pageId: string
  revisionId: string
  latestQuoteId: string | null
  expiresAt: Date
}

/** A session with the payment it is being paid by, and the price it was given. */
export interface PayingCheckoutSession {
  id: string
  pageId: string
  revisionId: string
  /** The quote the intent was created for, exactly as it was signed. */
  quote: unknown
}

/**
 * What a payment event can leave a session at.
 *
 * `open` is where a failed attempt lands: a declined card is not the end of
 * a checkout, it is the customer reaching for another one, and the intent
 * stays confirmable. `processing` is a payment waiting on the customer —
 * a bank's 3D Secure challenge, per stripe-integration.md § Failure Modes.
 * `abandoned` is a canceled intent, which Stripe will not revive.
 */
export type AttemptStatus = "open" | "processing" | "abandoned"

/**
 * recorded — the session moved.
 * decided — it is already paid, abandoned or expired, and did not move.
 * unknown — no session is being paid by this intent.
 */
export type AttemptRecord = "recorded" | "decided" | "unknown"

const COLUMNS = {
  id: true,
  pageId: true,
  revisionId: true,
  latestQuoteId: true,
  expiresAt: true,
} as const

export const checkoutSessionRepository = {
  /** Opens one, for a browser that arrived without a session. */
  async open(input: OpenCheckoutSession): Promise<StoredCheckoutSession> {
    return prisma.checkoutSession.create({
      data: {
        pageId: input.pageId,
        revisionId: input.revisionId,
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
        expiresAt: new Date(input.now.getTime() + CHECKOUT_SESSION_LIFETIME_MS),
      },
      select: COLUMNS,
    })
  },

  /**
   * The open session with this id on this page and revision, or null.
   *
   * Only `open` resolves. A session being paid for is `processing`, and one
   * that has been paid is `completed`; re-pricing either would be quoting a
   * cart somebody has already committed to.
   *
   * On the stroke of its expiry it is still good, which is the reading
   * `hasExpired` takes of a quote's. Two modules disagreeing by a
   * millisecond about when something dies is how an hour is lost to a bug
   * that only appears on a round number.
   */
  async find(
    id: string,
    at: { pageId: string; revisionId: string; now: Date },
  ): Promise<StoredCheckoutSession | null> {
    return prisma.checkoutSession.findFirst({
      where: {
        id,
        pageId: at.pageId,
        revisionId: at.revisionId,
        status: "open",
        expiresAt: { gte: at.now },
      },
      select: COLUMNS,
    })
  },

  /**
   * Records the payment a session is being paid by, and what it was quoted.
   *
   * Written when the intent is created, which is the moment Stripe is told
   * what to charge. The webhook that says the payment succeeded arrives
   * minutes or days later and carries no prices of ours — this is the only
   * record of what the customer agreed to, and the only thing an order's
   * lines can be built from.
   *
   * The quote is frozen rather than re-derived. Re-pricing at webhook time
   * would quote today's catalogue against yesterday's cart, and a merchant
   * who changed a price between the payment and the delivery would see the
   * order disagree with the receipt their customer is holding.
   */
  async recordIntent(id: string, intentId: string, quote: unknown): Promise<void> {
    await prisma.checkoutSession.update({
      where: { id },
      data: { stripePaymentIntentId: intentId, quote: quote as object },
    })
  },

  /**
   * The session a payment belongs to, or null.
   *
   * How a webhook gets from an intent to the cart it was for. Not scoped to
   * a tenant and not filtered by status or expiry: a payment that succeeded
   * is a fact about money, and a session that has since expired or been
   * completed still has to be able to explain it.
   */
  async findByIntent(intentId: string): Promise<PayingCheckoutSession | null> {
    return prisma.checkoutSession.findUnique({
      where: { stripePaymentIntentId: intentId },
      select: { id: true, pageId: true, revisionId: true, quote: true },
    })
  },

  /**
   * Where an attempt stands, when a payment event says it moved.
   *
   * `AttemptStatus` has no `completed`: that one is written inside the
   * order's transaction, because a session is only paid once there is an
   * order to prove it. Nor `expired`, which belongs to the clock.
   */
  async recordAttempt(intentId: string, status: AttemptStatus): Promise<AttemptRecord> {
    /*
     * Guarded in the WHERE rather than read-then-written. A succeeded and a
     * failed event for one intent can be delivered at once — Stripe sends
     * both when a retry on the same intent goes through — and the order of
     * two handlers is not ours to choose. Narrowing the write to the
     * undecided statuses is what stops the loser reopening a paid session.
     */
    const moved = await prisma.checkoutSession.updateMany({
      // The undecided statuses, and only those: `completed`, `abandoned` and
      // `expired` are final.
      where: { stripePaymentIntentId: intentId, status: { in: ["open", "processing"] } },
      data: { status },
    })

    if (moved.count > 0) return "recorded"

    /*
     * Nothing moved, and the two reasons are not the same thing. No row at
     * all is a payment on the merchant's own account, which is theirs to
     * make and ours to ignore. A row that is already decided is the race
     * above, and worth a line in the log rather than silence.
     */
    const existing = await prisma.checkoutSession.findUnique({
      where: { stripePaymentIntentId: intentId },
      select: { id: true },
    })

    return existing === null ? "unknown" : "decided"
  },

  /**
   * Records the quote this session was last given.
   *
   * Intent creation reads it to refuse a quote that is ours, unexpired and
   * no longer current — a customer with two tabs open can otherwise pay the
   * cheaper of two carts.
   */
  async recordQuote(id: string, quoteId: string): Promise<void> {
    await prisma.checkoutSession.update({ where: { id }, data: { latestQuoteId: quoteId } })
  },

  /**
   * Records the non-payment fields the customer filled in.
   *
   * § Disputes names "the customer's submitted form data" as part of the
   * evidence package. `Order.formData` is where it belongs — on the
   * financial record, with the financial record's retention — and the
   * session is how it gets there: `orderRepository.record` copies it at
   * creation, as it already copies the IP and the user agent.
   *
   * ## Why not Submission
   *
   * The forms plugin's table serves form pages and is keyed on `pageId`
   * alone, with no link to a session, an order or a payment. Nothing in it
   * can be attributed to a purchase, and attributing by page and timestamp
   * is not something that belongs in dispute evidence.
   *
   * ## The values are checked before they get here
   *
   * Against the page's own published document, by the same rules the
   * submissions route applies — which fields existed, which were required,
   * which were conditional. This writes what it is given.
   *
   * ## Set, not merged
   *
   * A customer who goes back and corrects an address has one answer, not
   * two, and the last thing they submitted is what they submitted. Merging
   * would keep a field they deleted and call it evidence.
   */
  async recordFields(id: string, fields: Prisma.InputJsonValue): Promise<void> {
    await prisma.checkoutSession.update({ where: { id }, data: { formData: fields } })
  },
}
