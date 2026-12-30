import "server-only"

import { Prisma, prisma } from "../client"
import type { TenantContext } from "../tenant"

/**
 * The record that a customer paid.
 *
 * docs/stripe-integration.md § Order Creation: within one transaction,
 * create the Order, create its OrderItems, mark the coupon redeemed. All of
 * it or none of it — an order whose lines did not land is a sale nobody can
 * fulfil, and a coupon marked redeemed beside an order that rolled back is a
 * discount somebody lost without buying anything.
 *
 * ## The constraint is the idempotency
 *
 * "The uniqueness constraint on `stripePaymentIntentId` is the last line of
 * defense. Application-level idempotency can lose a race; a database
 * constraint cannot." Two deliveries of one `payment_intent.succeeded`,
 * arriving together, both find no order and both insert. One of them loses,
 * and losing is the correct outcome rather than an error: the answer to
 * "has this payment been recorded" is yes, by the other one.
 *
 * So a duplicate comes back as the order that already exists, with
 * `created: false`. A caller that fires a confirmation email on `true`
 * sends exactly one however many times Stripe delivers the event.
 *
 * ## The session is closed by the same transaction
 *
 * A session whose payment produced an order is `completed`, and nothing
 * else may be quoted or paid against it. Doing that in a second statement
 * afterwards would leave a window where an order exists and the cart that
 * made it is still open.
 *
 * ## The evidence travels with the money
 *
 * `ip` and `userAgent` are copied from the session rather than asked for
 * again, because they were recorded when the customer was actually there.
 * docs/database.md keeps them with the financial record, on the financial
 * record's retention, since answering a dispute months later is the whole
 * reason they exist.
 */

/** Mirrors the schema's `OrderItemKind`, which the product layer does not import. */
export type OrderItemKind = "product" | "bump" | "shipping" | "discount" | "tax"

export interface NewOrderItem {
  nodeId: string
  kind: OrderItemKind
  label: string
  quantity: number
  unitAmount: number
  amount: number
}

export interface NewOrder {
  checkoutSessionId: string
  pageId: string
  revisionId: string
  stripeAccountId: string
  stripePaymentIntentId: string

  currency: string
  subtotal: number
  discount: number
  tax: number
  shipping: number
  total: number

  items: readonly NewOrderItem[]
}

export interface RecordedOrder {
  id: string
  /** False when this payment already had an order. Side effects go here. */
  created: boolean
}

/** What Stripe says has been refunded on one payment, in total. */
export interface RefundFacts {
  stripePaymentIntentId: string
  /**
   * Everything refunded so far, not this refund's own amount.
   *
   * Stripe reports a running total on the charge, which is what makes this
   * write idempotent: the same delivery twice sets the same figure, and
   * three partial refunds in any order of arrival end at the same place.
   */
  amountRefunded: number
}

/**
 * recorded — the order moved.
 * stale — a later delivery already recorded more. Nothing was written.
 * unknown — no order was made for this payment.
 */
export type RefundRecord = "recorded" | "stale" | "unknown"

/** What Stripe says a dispute on one payment now is. */
export interface DisputeFacts {
  stripePaymentIntentId: string
  /**
   * The state the dispute is in, not the event that arrived.
   *
   * The caller retrieves the dispute from Stripe rather than reading the
   * delivered payload, so a `charge.dispute.created` redelivered an hour
   * after the dispute was lost carries `lost` here. A handler keyed on the
   * event type instead would write `open` over a settled order with no
   * event left to clear it.
   */
  disputeStatus: DisputeStatus
}

/** Mirrors the schema's `DisputeStatus`, which the product layer does not import. */
export type DisputeStatus = "none" | "open" | "won" | "lost"

/**
 * recorded — the order now says what the dispute is.
 * stale — the dispute is settled, and this would unsettle it.
 * unknown — no order was made for this payment.
 */
export type DisputeRecord = "recorded" | "stale" | "unknown"

/** Where a dispute stops. Nothing moves an order back out of one of these. */
const SETTLED: readonly DisputeStatus[] = ["won", "lost"]

/**
 * Everything § Disputes says a merchant needs to answer a chargeback.
 *
 * "the published revision as rendered at purchase time; the customer's
 * submitted form data; timestamps, IP, user agent; the exact terms and
 * refund policy shown". The last of those is not a column: the terms and
 * the refund policy were nodes on the page, so they come back inside the
 * revision's schema, which is the whole reason the revision travels with
 * the order rather than a copy of the words.
 */
export interface DisputeEvidence {
  orderId: string
  /** Which project owns it. An audit entry is written against this. */
  projectId: string
  pageId: string

  stripePaymentIntentId: string
  stripeAccountId: string

  currency: string
  total: number
  amountRefunded: number
  status: OrderStatus
  disputeStatus: DisputeStatus

  /** When the customer paid. The timestamp a dispute is argued against. */
  paidAt: Date
  ip: string | null
  userAgent: string | null
  /** The non-payment fields the customer filled in, as submitted. */
  formData: Prisma.JsonValue

  items: readonly EvidenceItem[]
  revision: EvidenceRevision
}

/** One line of what was bought, frozen at purchase time. */
export interface EvidenceItem {
  nodeId: string
  kind: OrderItemKind
  label: string
  quantity: number
  unitAmount: number
  amount: number
}

/**
 * Who to tell about a dispute, and enough to tell them.
 *
 * § Disputes: "Merchant notified immediately (email + in-app)". Keyed on
 * the payment rather than scoped to an owner, because a webhook has no
 * tenant — the same reason `recordDispute` is.
 */
export interface DisputeNotice {
  orderId: string
  /**
   * Whose account it is.
   *
   * The address says where to write; this says who to tell in the product.
   * An in-app notice is addressed to a person rather than a mailbox, so it
   * is the one thing the email did not need and the dashboard cannot do
   * without.
   */
  userId: string
  projectId: string
  projectName: string
  pageTitle: string
  /** The owner's address, lower-cased as the account stores it. */
  email: string
  /** Null when they never gave one. A greeting falls back to the address. */
  fullName: string | null
  /**
   * False when the address was never proven.
   *
   * Reported rather than filtered on. An unverified address is not a
   * channel to trust with somebody's chargeback, but refusing to answer at
   * all would make an order that is ours indistinguishable from one that is
   * not, and the caller would log the wrong thing about it.
   *
   * In practice an account holding orders has signed in to publish the
   * checkout that took them, so this is near-always true. Near is not
   * always, and silently writing to an unproven address is the kind of
   * thing that is only noticed afterwards.
   */
  emailVerified: boolean
  currency: string
  total: number
  amountRefunded: number
}

/**
 * The page exactly as the customer saw it.
 *
 * Immutable per history-versioning.md, which is what makes it evidence
 * rather than an account of what the page says today. `rendererVersion` and
 * `schemaVersion` are part of that: they say which renderer would reproduce
 * it, so "this is what they saw" can actually be demonstrated.
 */
export interface EvidenceRevision {
  id: string
  number: number
  schema: Prisma.JsonValue
  theme: Prisma.JsonValue
  symbols: Prisma.JsonValue
  schemaVersion: string
  rendererVersion: string
  contentHash: string | null
  /** When the revision was created, which is when it was published. */
  publishedAt: Date
}

/**
 * What a merchant's own refund request needs to know about an order.
 *
 * The account comes off the order rather than off the project's current
 * connection, because it is the account the payment was actually taken on.
 * A merchant who reconnected a different Stripe account since, or
 * disconnected entirely, still has refunds to make on what they already
 * sold, and asking the wrong account would find no such payment.
 */
export interface RefundableOrder {
  id: string
  /** Which project owns it. The audit entry is written against this. */
  projectId: string
  stripePaymentIntentId: string
  stripeAccountId: string
  currency: string
  total: number
  amountRefunded: number
  status: OrderStatus
}

/** Mirrors the schema's `OrderStatus`, which the product layer does not import. */
export type OrderStatus = "paid" | "refund_pending" | "partially_refunded" | "refunded"

/**
 * marked — the order now says a refund is on its way.
 * overtaken — the webhook got there first. Nothing was written, and nothing
 *   needed to be: the order already says what was refunded.
 */
export type RefundMark = "marked" | "overtaken"

/**
 * The half-open period a reconciliation run covers.
 *
 * Mirrors `ChargeWindow` on the Stripe side: `start` inclusive, `end`
 * exclusive, so consecutive windows neither overlap nor leave a gap. One
 * order counted twice is a discrepancy nobody can explain.
 */
export interface ReconciliationWindow {
  start: Date
  end: Date
}

/**
 * One of our orders, as reconciliation needs to see it.
 *
 * docs/stripe-integration.md § Reconciliation lists our orders for the
 * period against Stripe's charges. Every field is something the comparison
 * does with it: `stripePaymentIntentId` is what a charge is matched on, `id`
 * is what a discrepancy names, `total` and `amountRefunded` are the two
 * figures that can disagree, and `currency` is on every discrepancy because
 * all of them are about money.
 *
 * `createdAt` is deliberately absent. It chose which orders are here and has
 * nothing left to say. Unlike a charge, an order cannot be waiting on
 * anything — the payment it records has already happened and the row is the
 * last step — so there is no grace period for a caller to apply to it.
 */
export interface ReconcilableOrder {
  id: string
  stripePaymentIntentId: string
  currency: string
  /** What we charged, in minor units. */
  total: number
  /** What we have recorded as refunded, in minor units. */
  amountRefunded: number
}

/**
 * The orders in a window, and whether that is all of them.
 *
 * Shaped like `ChargeListing` and flagged for the same reason: a partial read
 * of either side does not produce a smaller answer, it produces a wrong one.
 * Orders missing from this listing make the charges behind them look like
 * charges with no order — an orphan charge, which § Reconciliation pages
 * on-call for. So truncation is reported, and the caller records a failed run
 * rather than comparing what it got.
 */
export interface OrderListing {
  orders: readonly ReconcilableOrder[]
  truncated: boolean
}

/**
 * The most orders one account's window may hold before the read is refused.
 *
 * A backstop rather than a policy. The Stripe side reads at most
 * `PAGE_SIZE * PAGE_LIMIT` charges, and an account with more orders than that
 * in one window necessarily has at least as many charges, so in practice the
 * charge side gives up first and this is never the binding limit. It is here
 * so that a window nobody anticipated cannot pull an unbounded number of rows
 * into one process, and it agrees with that product so that neither side is
 * the surprising one.
 */
const RECONCILIATION_LIMIT = 5_000

/**
 * What a refunded total says an order is now.
 *
 * Nothing refunded leaves it `paid`, which only matters because the figure
 * arrives from outside: a `charge.refunded` carrying a zero would otherwise
 * mark an order partially refunded for no money.
 *
 * At or past the total it is `refunded`. Past is reachable — Stripe refunds
 * against the charge, and a merchant who refunds by hand from their own
 * dashboard is not bound by our arithmetic — and "more than all of it" is
 * still all of it.
 */
function statusFor(
  amountRefunded: number,
  total: number,
): "paid" | "partially_refunded" | "refunded" {
  if (amountRefunded <= 0) return "paid"
  if (amountRefunded >= total) return "refunded"

  return "partially_refunded"
}

export const orderRepository = {
  /**
   * Records an order for a payment, once.
   *
   * Everything in one transaction, and the coupon only inside it. A hold
   * that became a redemption beside an order that then failed to write
   * would be a discount spent on nothing.
   */
  async record(order: NewOrder): Promise<RecordedOrder> {
    try {
      return await prisma.$transaction(async (tx) => {
        const session = await tx.checkoutSession.update({
          where: { id: order.checkoutSessionId },
          data: { status: "completed" },
          select: { ip: true, userAgent: true, formData: true },
        })

        const created = await tx.order.create({
          data: {
            pageId: order.pageId,
            revisionId: order.revisionId,
            checkoutSessionId: order.checkoutSessionId,
            stripeAccountId: order.stripeAccountId,
            stripePaymentIntentId: order.stripePaymentIntentId,
            currency: order.currency,
            subtotal: order.subtotal,
            discount: order.discount,
            tax: order.tax,
            shipping: order.shipping,
            total: order.total,
            ip: session.ip,
            userAgent: session.userAgent,
            /*
             * Spread rather than assigned, so a checkout that collected no
             * fields leaves the column null rather than holding a JSON
             * null. The two read the same from TypeScript and differently
             * from Postgres, and "nothing was asked" is not "they answered
             * nothing".
             */
            ...(session.formData === null ? {} : { formData: session.formData }),
            items: { create: order.items.map((item) => ({ ...item })) },
          },
          select: { id: true },
        })

        /*
         * Only a hold this session is still holding. A redemption that was
         * released, or one that belongs to somebody else's session, is not
         * this order's to spend — and `updateMany` rather than `update`
         * because a cart with no coupon has nothing here at all.
         */
        await tx.couponRedemption.updateMany({
          where: { checkoutSessionId: order.checkoutSessionId, status: "held" },
          data: { status: "redeemed", orderId: created.id },
        })

        return { id: created.id, created: true }
      })
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error
      }

      /*
       * Another delivery of the same event got there first. The order it
       * made is the answer; anything else would be a second record of one
       * payment, which is the thing the constraint exists to prevent.
       */
      const existing = await prisma.order.findUnique({
        where: { stripePaymentIntentId: order.stripePaymentIntentId },
        select: { id: true },
      })

      if (existing === null) throw error

      return { id: existing.id, created: false }
    }
  },

  /**
   * Records what has been refunded on a payment, and what that makes it.
   *
   * § Refunds: "The order status is updated by webhook, not by the API
   * response — the same trust rule as payment." A refund our dashboard
   * asked for and a refund the merchant made from Stripe's own dashboard
   * arrive here identically, which is the point of putting the write on
   * this side rather than beside the request.
   *
   * ## The figure is set, not added to
   *
   * Stripe reports the running total, so assignment is what makes this
   * idempotent and order-independent at once. Adding would double a
   * redelivered event, and partial refunds "accumulate" in Stripe's
   * counting rather than in ours.
   *
   * ## A smaller figure than we hold is refused
   *
   * Two refunds delivered backwards would otherwise write the first one's
   * total over the second's and leave the order claiming less was returned
   * than actually was. The comparison is in the `WHERE`, so a delivery that
   * loses the race loses it in the database rather than in a read somebody
   * else has already invalidated. Equal is allowed through: it writes the
   * same values, and refusing it would make a duplicate look like a
   * conflict.
   */
  async recordRefund(facts: RefundFacts): Promise<RefundRecord> {
    /*
     * The total is needed to know what the refund amounts to, and no
     * `updateMany` can compare two columns. It is safe to read first
     * because an order's total never changes after it is written — only
     * `amountRefunded` moves, and that one is guarded below.
     */
    const order = await prisma.order.findUnique({
      where: { stripePaymentIntentId: facts.stripePaymentIntentId },
      select: { total: true },
    })

    if (order === null) return "unknown"

    const moved = await prisma.order.updateMany({
      where: {
        stripePaymentIntentId: facts.stripePaymentIntentId,
        amountRefunded: { lte: facts.amountRefunded },
      },
      data: {
        amountRefunded: facts.amountRefunded,
        status: statusFor(facts.amountRefunded, order.total),
      },
    })

    return moved.count > 0 ? "recorded" : "stale"
  },

  /**
   * Records what a dispute on a payment has become.
   *
   * docs/stripe-integration.md § Disputes: `charge.dispute.created` flags
   * the order and `charge.dispute.closed` records the outcome. Both arrive
   * here as the state the dispute is in rather than as the event that
   * happened, which is what makes redelivery and out-of-order delivery
   * harmless — see `DisputeFacts.disputeStatus`.
   *
   * ## `none` is a real outcome
   *
   * An inquiry — Stripe's `warning_needs_response` — opens and closes
   * through these same two events, and one that closes with no dispute
   * behind it leaves the order undisputed rather than won. An order holds
   * one status, so the absence of a dispute has to be writable.
   *
   * ## A settled dispute is not reopened
   *
   * The guard is in the `WHERE`, so two deliveries racing lose it in the
   * database rather than in a read one of them has already invalidated.
   *
   * It costs the one case a single column cannot represent: a second
   * dispute raised after a first was settled leaves the row showing the
   * first one's outcome. That is the better way to be wrong. The merchant
   * still hears about it, because the handler alerts on the event rather
   * than on the column, and § Reconciliation is what corrects the row —
   * whereas a rule that let `open` win would let one late redelivery flag
   * every settled order in the account.
   */
  async recordDispute(facts: DisputeFacts): Promise<DisputeRecord> {
    const moved = await prisma.order.updateMany({
      where: {
        stripePaymentIntentId: facts.stripePaymentIntentId,
        ...(SETTLED.includes(facts.disputeStatus)
          ? {}
          : { disputeStatus: { notIn: [...SETTLED] } }),
      },
      data: { disputeStatus: facts.disputeStatus },
    })

    if (moved.count > 0) return "recorded"

    /*
     * Nothing was written, which is two different things: a payment we
     * never recorded an order for, and an order whose dispute is settled.
     * Unlike `recordRefund` this needs no read to do the write, so the
     * second statement sits on the path that has something to explain
     * rather than in front of every write.
     */
    const found = await prisma.order.count({
      where: { stripePaymentIntentId: facts.stripePaymentIntentId },
    })

    return found > 0 ? "stale" : "unknown"
  },

  /**
   * Everything a merchant needs to answer a dispute, or null.
   *
   * § Disputes: "Evidence package assembled automatically". The merchant
   * submits it from Stripe's own dashboard — we are not the merchant of
   * record and have no business filing on their behalf — so this assembles
   * and nothing more.
   *
   * Owner-scoped by the same join as `findForRefund`, and an order
   * belonging to somebody else reads as one that is not there. Telling the
   * two apart would let anyone with an order id learn which ids exist.
   *
   * ## A deleted project still answers
   *
   * The one place this differs from `findForRefund`, deliberately. A
   * refund through a thrown-away checkout is something Stripe's own
   * dashboard can do; this is not. Only we hold the revision the customer
   * saw, and § Connect Disconnection keeps order history precisely because
   * "those records may be needed for tax, dispute, or legal purposes years
   * later". A merchant who deleted the project and then got a chargeback
   * has nowhere else to go.
   *
   * ## It does not ask whether the order is disputed
   *
   * `disputeStatus` comes back rather than being required, for two
   * reasons. Assembling on `charge.dispute.created` would otherwise race
   * the write that flags the order, and the evidence is the order's own
   * record in any case — a merchant arguing a refund wants the same
   * package. What to do about an undisputed order is the caller's to
   * decide, with the status in hand.
   */
  /**
   * Who to tell that an order has been disputed, or null.
   *
   * A deleted project still answers, for the reason `findDisputeEvidence`
   * gives: a chargeback is money, and a merchant who threw the checkout
   * away is still the one it is taken from.
   */
  async findDisputeNotice(stripePaymentIntentId: string): Promise<DisputeNotice | null> {
    const order = await prisma.order.findUnique({
      where: { stripePaymentIntentId },
      select: {
        id: true,
        currency: true,
        total: true,
        amountRefunded: true,
        page: {
          select: {
            title: true,
            projectId: true,
            project: {
              select: {
                name: true,
                user: {
                  select: { id: true, email: true, fullName: true, emailVerifiedAt: true },
                },
              },
            },
          },
        },
      },
    })

    if (order === null) return null

    const { page } = order
    const { user } = page.project

    return {
      orderId: order.id,
      userId: user.id,
      projectId: page.projectId,
      projectName: page.project.name,
      pageTitle: page.title,
      email: user.email,
      fullName: user.fullName,
      emailVerified: user.emailVerifiedAt !== null,
      currency: order.currency,
      total: order.total,
      amountRefunded: order.amountRefunded,
    }
  },

  async findDisputeEvidence(
    tenant: TenantContext,
    orderId: string,
  ): Promise<DisputeEvidence | null> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, page: { project: { userId: tenant.userId } } },
      select: {
        id: true,
        pageId: true,
        stripePaymentIntentId: true,
        stripeAccountId: true,
        currency: true,
        total: true,
        amountRefunded: true,
        status: true,
        disputeStatus: true,
        createdAt: true,
        ip: true,
        userAgent: true,
        formData: true,
        page: { select: { projectId: true } },
        items: {
          select: {
            nodeId: true,
            kind: true,
            label: true,
            quantity: true,
            unitAmount: true,
            amount: true,
          },
        },
        revision: {
          select: {
            id: true,
            number: true,
            schema: true,
            theme: true,
            symbols: true,
            schemaVersion: true,
            rendererVersion: true,
            contentHash: true,
            createdAt: true,
          },
        },
      },
    })

    if (order === null) return null

    const { page, items, revision, createdAt, id, ...facts } = order

    return {
      ...facts,
      orderId: id,
      projectId: page.projectId,
      paidAt: createdAt,
      items,
      revision: {
        id: revision.id,
        number: revision.number,
        schema: revision.schema,
        theme: revision.theme,
        symbols: revision.symbols,
        schemaVersion: revision.schemaVersion,
        rendererVersion: revision.rendererVersion,
        contentHash: revision.contentHash,
        publishedAt: revision.createdAt,
      },
    }
  },

  /**
   * The order a merchant may refund, or null.
   *
   * § Refunds, the two steps before any money moves: "Authorize: Owner or
   * Administrator on the owning project", then "Verify the order belongs to
   * this project". A project has exactly one owner in this schema — there
   * are no roles to check yet — so both steps are the one join below, from
   * the order through its page to the project's user.
   *
   * An order belonging to somebody else reads as one that is not there.
   * Telling the two apart would let anyone with an order id learn which ids
   * exist, and the caller has the same thing to do either way.
   *
   * A deleted project is excluded. Refunding through a checkout the
   * merchant has thrown away is not an operation the dashboard offers, and
   * a merchant who wants their money back out of a deleted project has
   * Stripe's own dashboard.
   */
  async findForRefund(tenant: TenantContext, orderId: string): Promise<RefundableOrder | null> {
    const order = await prisma.order.findFirst({
      where: { id: orderId, page: { project: { userId: tenant.userId, deletedAt: null } } },
      select: {
        id: true,
        stripePaymentIntentId: true,
        stripeAccountId: true,
        currency: true,
        total: true,
        amountRefunded: true,
        status: true,
        page: { select: { projectId: true } },
      },
    })

    if (order === null) return null

    const { page, ...facts } = order

    return { ...facts, projectId: page.projectId }
  },

  /**
   * Our side of § Reconciliation: the orders one account took in a window.
   *
   * Not tenant-scoped, and keyed on the connected account rather than the
   * project, for the reason `reconciliationRepository` gives: Stripe's charges
   * are keyed on the account, one account can serve several projects, and the
   * caller is a scheduled job with no tenant.
   *
   * ## Every order counts
   *
   * No status filter. A refunded order is still an order Stripe holds a charge
   * for, and leaving it out would turn it into a charge with no order of ours
   * — an orphan charge, reported about a payment that reconciled perfectly.
   *
   * A deleted project's orders count too, unlike `findForRefund`. § Connect
   * Disconnection keeps order history because those records are needed years
   * later, and the money behind them was taken whatever became of the checkout
   * afterwards. Stripe will list the charge either way, so excluding the order
   * would not hide the payment, only our record of it.
   *
   * ## One more row than the limit
   *
   * The read asks for `RECONCILIATION_LIMIT + 1`, so that "exactly the limit"
   * and "more than the limit" are different answers. Taking the limit exactly
   * and calling it truncated would fail a run that had in fact read
   * everything.
   */
  async findForReconciliation(
    stripeAccountId: string,
    window: ReconciliationWindow,
  ): Promise<OrderListing> {
    const rows = await prisma.order.findMany({
      where: {
        stripeAccountId,
        createdAt: { gte: window.start, lt: window.end },
      },
      select: {
        id: true,
        stripePaymentIntentId: true,
        currency: true,
        total: true,
        amountRefunded: true,
      },
      orderBy: { createdAt: "asc" },
      take: RECONCILIATION_LIMIT + 1,
    })

    if (rows.length > RECONCILIATION_LIMIT) {
      return { orders: rows.slice(0, RECONCILIATION_LIMIT), truncated: true }
    }

    return { orders: rows, truncated: false }
  },

  /**
   * Says a refund has been asked for and is not settled yet.
   *
   * § Refunds puts this after the Stripe call and before the webhook, which
   * is a window Stripe can beat us through: `charge.refunded` is often
   * delivered while the `refunds.create` response is still in flight. A
   * plain write here would then put `refund_pending` over the
   * `partially_refunded` the webhook had already decided, and nothing would
   * ever clear it — the event that would have is spent.
   *
   * So the figure read before the refund was asked for is the guard. If it
   * still stands, no webhook has landed and the order is ours to mark. If
   * it has moved, one has, and the order is already more correct than this
   * would make it.
   *
   * `refunded` is not markable. Nothing is outstanding on it, so a refund
   * pending against it would be pending forever. The route's own arithmetic
   * refuses that case first; this is the same answer one statement later,
   * where a race cannot get between the two.
   *
   * An order already pending is, since a merchant may ask for a second
   * partial refund while the first is still on its way. That write changes
   * nothing, which is the honest answer: a refund is pending.
   *
   * Scoped to the owner again, rather than trusting that the caller used
   * `findForRefund`. The cost is one join on a write that happens when a
   * merchant presses a button.
   */
  async markRefundPending(
    tenant: TenantContext,
    orderId: string,
    amountRefunded: number,
  ): Promise<RefundMark> {
    const marked = await prisma.order.updateMany({
      where: {
        id: orderId,
        page: { project: { userId: tenant.userId, deletedAt: null } },
        amountRefunded,
        status: { in: ["paid", "refund_pending", "partially_refunded"] },
      },
      data: { status: "refund_pending" },
    })

    return marked.count > 0 ? "marked" : "overtaken"
  },
}
