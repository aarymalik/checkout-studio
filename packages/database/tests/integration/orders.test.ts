import { beforeEach, describe, expect, it } from "vitest"

import {
  checkoutSessionRepository,
  couponRepository,
  orderRepository,
  stripeConnectionRepository,
} from "../../src"
import type { NewOrder } from "../../src"
import { pageRepository } from "../../src/repositories/page"
import { projectRepository } from "../../src/repositories/project"
import { revisionRepository } from "../../src/repositories/revision"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * The record that a customer paid.
 *
 * Two properties carry this. One payment produces one order however many
 * times Stripe delivers the event, which is the constraint doing the work
 * rather than a check that could lose a race. And the whole of it lands or
 * none of it does — an order whose lines did not arrive is a sale nobody
 * can fulfil, and a coupon redeemed beside an order that rolled back is a
 * discount somebody lost without buying anything.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

let counter = 0

interface Fixture {
  userId: string
  projectId: string
  pageId: string
  revisionId: string
  sessionId: string
}

/**
 * A checkout to buy through.
 *
 * Given a fixture, a second one under the same owner and project. Two
 * orders one merchant holds is what proves an order id is actually read:
 * with a fresh tenant each time, a query that ignored the id would still
 * find the only row there was.
 */
async function aCheckout(within?: Fixture): Promise<Fixture> {
  counter += 1
  const tenant = within ? { userId: within.userId } : await createTenant()
  const projectId =
    within?.projectId ??
    (
      await projectRepository.create(tenant, {
        name: "P",
        slug: `p-${String(Date.now())}-${String(counter)}`,
      })
    ).id
  const scoped = { ...tenant, projectId }

  const page = await pageRepository.create(scoped, {
    title: "Checkout",
    slug: `checkout-${String(counter)}`,
    draftSchema: { version: "1.0.0", nodes: {} },
  })

  const revision = await revisionRepository.create(scoped, {
    pageId: page.id,
    kind: "publish",
    schema: { version: "1.0.0", nodes: {} },
    theme: {},
    schemaVersion: "1.0.0",
    rendererVersion: "1.0.0",
    createdBy: "test",
  })

  if (revision === null) throw new Error("no revision")

  const session = await checkoutSessionRepository.open({
    pageId: page.id,
    revisionId: revision.id,
    ip: "203.0.113.4",
    userAgent: "A browser",
    now: NOW,
  })

  return {
    userId: tenant.userId,
    projectId,
    pageId: page.id,
    revisionId: revision.id,
    sessionId: session.id,
  }
}

function orderFor(fixture: Fixture, overrides: Partial<NewOrder> = {}): NewOrder {
  return {
    checkoutSessionId: fixture.sessionId,
    pageId: fixture.pageId,
    revisionId: fixture.revisionId,
    stripeAccountId: "acct_merchant",
    stripePaymentIntentId: "pi_1",
    currency: "GBP",
    subtotal: 8_000,
    discount: 0,
    tax: 1_500,
    shipping: 500,
    total: 10_000,
    items: [
      {
        nodeId: "node_1",
        kind: "product",
        label: "A thing",
        quantity: 2,
        unitAmount: 4_000,
        amount: 8_000,
      },
      {
        nodeId: "node_2",
        kind: "shipping",
        label: "Post",
        quantity: 1,
        unitAmount: 500,
        amount: 500,
      },
    ],
    ...overrides,
  }
}

async function anOrder(fixture: Fixture, overrides: Partial<NewOrder> = {}): Promise<string> {
  const recorded = await orderRepository.record(orderFor(fixture, overrides))

  return recorded.id
}

async function stateOf(id: string): Promise<{ status: string; amountRefunded: number }> {
  return prisma.order.findUniqueOrThrow({
    where: { id },
    select: { status: true, amountRefunded: true },
  })
}

async function disputeOf(id: string): Promise<string> {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id },
    select: { disputeStatus: true },
  })

  return order.disputeStatus
}

beforeEach(truncateAll)

describe("recording an order", () => {
  it("says it was created, and what it is", async () => {
    const fixture = await aCheckout()

    const recorded = await orderRepository.record(orderFor(fixture))

    expect(recorded.created).toBe(true)

    const order = await prisma.order.findUnique({ where: { id: recorded.id } })

    expect(order).toMatchObject({
      pageId: fixture.pageId,
      revisionId: fixture.revisionId,
      checkoutSessionId: fixture.sessionId,
      stripeAccountId: "acct_merchant",
      stripePaymentIntentId: "pi_1",
      currency: "GBP",
      subtotal: 8_000,
      discount: 0,
      tax: 1_500,
      shipping: 500,
      total: 10_000,
      status: "paid",
    })
  })

  it("freezes the lines it was bought with", async () => {
    const fixture = await aCheckout()

    const recorded = await orderRepository.record(orderFor(fixture))

    const items = await prisma.orderItem.findMany({
      where: { orderId: recorded.id },
      orderBy: { nodeId: "asc" },
    })

    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      nodeId: "node_1",
      kind: "product",
      label: "A thing",
      quantity: 2,
      unitAmount: 4_000,
      amount: 8_000,
    })
    expect(items[1]).toMatchObject({ nodeId: "node_2", kind: "shipping", amount: 500 })
  })

  it("keeps the evidence a dispute is answered with", async () => {
    // Recorded when the customer was actually there, and kept with the
    // financial record rather than asked for again months later.
    const fixture = await aCheckout()

    const recorded = await orderRepository.record(orderFor(fixture))

    expect(await prisma.order.findUnique({ where: { id: recorded.id } })).toMatchObject({
      ip: "203.0.113.4",
      userAgent: "A browser",
    })
  })

  it("closes the session the same moment", async () => {
    // Doing it afterwards would leave a window where an order exists and the
    // cart that made it is still open.
    const fixture = await aCheckout()

    await orderRepository.record(orderFor(fixture))

    const session = await prisma.checkoutSession.findUnique({ where: { id: fixture.sessionId } })

    expect(session?.status).toBe("completed")
  })
})

describe("the fields a customer filled in", () => {
  it("travel from the session onto the order", async () => {
    // § Disputes needs them on the financial record, with the financial
    // record's retention. Copied at creation, as the IP and the user agent
    // already are, because the session is not kept for ever.
    const fixture = await aCheckout()

    await checkoutSessionRepository.recordFields(fixture.sessionId, {
      email: "buyer@example.com",
      "delivery-note": "Leave with a neighbour",
    })

    const id = await anOrder(fixture)

    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id }, select: { formData: true } }))
        .formData,
    ).toStrictEqual({ email: "buyer@example.com", "delivery-note": "Leave with a neighbour" })
  })

  it("leave the column alone on a checkout that collected none", async () => {
    /*
     * Null rather than a JSON null. The two read the same from TypeScript
     * and differently from Postgres, and "nothing was asked" is not "they
     * answered nothing".
     */
    const id = await anOrder(await aCheckout())

    const stored = await prisma.$queryRaw<{ isNull: boolean }[]>`
      SELECT "formData" IS NULL AS "isNull" FROM "Order" WHERE id = ${id}
    `

    expect(stored[0]?.isNull).toBe(true)
  })

  it("are the last ones submitted, not every one ever submitted", async () => {
    // A customer who goes back and corrects an address has one answer, not
    // two. Merging would keep a field they deleted and call it evidence.
    const fixture = await aCheckout()

    await checkoutSessionRepository.recordFields(fixture.sessionId, {
      email: "typo@example.com",
      phone: "0100",
    })
    await checkoutSessionRepository.recordFields(fixture.sessionId, {
      email: "buyer@example.com",
    })

    const id = await anOrder(fixture)

    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id }, select: { formData: true } }))
        .formData,
    ).toStrictEqual({ email: "buyer@example.com" })
  })

  it("reach the evidence package a dispute is answered with", async () => {
    const fixture = await aCheckout()

    await checkoutSessionRepository.recordFields(fixture.sessionId, { email: "buyer@example.com" })

    const id = await anOrder(fixture)

    expect(
      (await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id))?.formData,
    ).toStrictEqual({ email: "buyer@example.com" })
  })

  it("are written against the session they belong to", async () => {
    const fixture = await aCheckout()
    const other = await aCheckout(fixture)

    await checkoutSessionRepository.recordFields(fixture.sessionId, { email: "buyer@example.com" })

    const id = await anOrder(other, { stripePaymentIntentId: "pi_2" })

    const stored = await prisma.$queryRaw<{ isNull: boolean }[]>`
      SELECT "formData" IS NULL AS "isNull" FROM "Order" WHERE id = ${id}
    `

    expect(stored[0]?.isNull).toBe(true)
  })
})

describe("a payment that already has an order", () => {
  it("answers with the order it already has", async () => {
    const fixture = await aCheckout()
    const first = await orderRepository.record(orderFor(fixture))

    const again = await orderRepository.record(orderFor(fixture))

    expect(again).toStrictEqual({ id: first.id, created: false })
  })

  it("leaves one order and one set of lines", async () => {
    const fixture = await aCheckout()
    await orderRepository.record(orderFor(fixture))

    await orderRepository.record(orderFor(fixture))

    expect(await prisma.order.count()).toBe(1)
    expect(await prisma.orderItem.count()).toBe(2)
  })

  it("loses the race rather than winning it twice", async () => {
    /*
     * Two deliveries arriving together both find no order and both insert.
     * The constraint decides, and losing is the correct outcome: the answer
     * to "has this payment been recorded" is yes, by the other one.
     */
    const fixture = await aCheckout()

    const outcomes = await Promise.all([
      orderRepository.record(orderFor(fixture)),
      orderRepository.record(orderFor(fixture)),
    ])

    expect(outcomes.filter((outcome) => outcome.created)).toHaveLength(1)
    expect(outcomes[0]?.id).toBe(outcomes[1]?.id)
    expect(await prisma.order.count()).toBe(1)
  })

  it("keeps two payments apart", async () => {
    const first = await aCheckout()
    const second = await aCheckout()

    await orderRepository.record(orderFor(first))
    const other = await orderRepository.record(orderFor(second, { stripePaymentIntentId: "pi_2" }))

    expect(other.created).toBe(true)
    expect(await prisma.order.count()).toBe(2)
  })
})

describe("the coupon a customer held", () => {
  async function aHold(fixture: Fixture): Promise<string> {
    const coupon = await prisma.coupon.create({
      data: { projectId: fixture.projectId, code: "SAVE10", type: "percent", value: 1000 },
    })

    const held = await couponRepository.hold({
      couponId: coupon.id,
      checkoutSessionId: fixture.sessionId,
      now: NOW,
    })

    if (held === null) throw new Error("no hold")

    return held.id
  }

  it("is spent by the order it paid for", async () => {
    const fixture = await aCheckout()
    const redemptionId = await aHold(fixture)

    const recorded = await orderRepository.record(orderFor(fixture))

    expect(await prisma.couponRedemption.findUnique({ where: { id: redemptionId } })).toMatchObject(
      { status: "redeemed", orderId: recorded.id },
    )
  })

  it("is not spent twice when the event arrives again", async () => {
    const fixture = await aCheckout()
    const redemptionId = await aHold(fixture)
    const first = await orderRepository.record(orderFor(fixture))

    await orderRepository.record(orderFor(fixture))

    expect(await prisma.couponRedemption.findUnique({ where: { id: redemptionId } })).toMatchObject(
      { status: "redeemed", orderId: first.id },
    )
    expect(await prisma.couponRedemption.count()).toBe(1)
  })

  it("is left alone when it belongs to another session", async () => {
    const mine = await aCheckout()
    const theirs = await aCheckout()
    const redemptionId = await aHold(theirs)

    await orderRepository.record(orderFor(mine))

    expect(await prisma.couponRedemption.findUnique({ where: { id: redemptionId } })).toMatchObject(
      { status: "held", orderId: null },
    )
  })

  it("is left alone when it was already released", async () => {
    const fixture = await aCheckout()
    const redemptionId = await aHold(fixture)
    await prisma.couponRedemption.update({
      where: { id: redemptionId },
      data: { status: "released" },
    })

    await orderRepository.record(orderFor(fixture))

    expect(await prisma.couponRedemption.findUnique({ where: { id: redemptionId } })).toMatchObject(
      { status: "released", orderId: null },
    )
  })
})

describe("a write that cannot complete", () => {
  it("leaves nothing behind", async () => {
    /*
     * All of it or none of it. A session closed beside no order would be a
     * cart nobody can pay for and no record of why.
     */
    const fixture = await aCheckout()

    await expect(
      orderRepository.record(orderFor(fixture, { revisionId: "rev_does_not_exist" })),
    ).rejects.toThrow()

    expect(await prisma.order.count()).toBe(0)
    expect(await prisma.orderItem.count()).toBe(0)

    const session = await prisma.checkoutSession.findUnique({ where: { id: fixture.sessionId } })

    expect(session?.status).toBe("open")
  })

  it("is raised rather than read as a duplicate", async () => {
    /*
     * The dangerous shape: a payment that does have an order, and a write
     * that failed for some other reason entirely. Reading the failure as
     * "already recorded" would answer with an unrelated order and report a
     * broken write as a success.
     */
    const fixture = await aCheckout()
    await orderRepository.record(orderFor(fixture))

    await expect(
      orderRepository.record(orderFor(fixture, { checkoutSessionId: "cs_does_not_exist" })),
    ).rejects.toThrow()
  })
})

/**
 * What has been refunded, and what that makes the order.
 *
 * The figure arrives from Stripe as a running total, so the properties
 * worth holding are that setting it twice changes nothing and that two
 * refunds delivered backwards still leave the larger figure standing.
 */
describe("recording a refund", () => {
  it("marks an order partly refunded when some of it comes back", async () => {
    const id = await anOrder(await aCheckout())

    expect(
      await orderRepository.recordRefund({
        stripePaymentIntentId: "pi_1",
        amountRefunded: 2_500,
      }),
    ).toBe("recorded")

    expect(await stateOf(id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 2_500,
    })
  })

  it("marks it refunded when all of it does", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 10_000 })

    expect(await stateOf(id)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
  })

  it("reads more than the total as refunded, not as something else", async () => {
    // A merchant refunding by hand from Stripe's dashboard is not bound by
    // our arithmetic, and more than all of it is still all of it.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 12_000 })

    expect(await stateOf(id)).toStrictEqual({ status: "refunded", amountRefunded: 12_000 })
  })

  it("leaves an order paid when nothing has come back", async () => {
    // The figure arrives from outside. A zero would otherwise mark an order
    // partly refunded for no money.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 0 })

    expect(await stateOf(id)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })

  it("accumulates, because Stripe counts the total rather than the refund", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })
    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 6_000 })

    expect(await stateOf(id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 6_000,
    })
  })

  it("records the same delivery twice without complaint", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    expect(
      await orderRepository.recordRefund({
        stripePaymentIntentId: "pi_1",
        amountRefunded: 2_500,
      }),
    ).toBe("recorded")

    expect(await stateOf(id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 2_500,
    })
  })

  it("refuses a figure smaller than the one it holds", async () => {
    /*
     * Two refunds delivered backwards. Writing the first one's total over
     * the second's would leave the order claiming less came back than
     * actually did, and the order they arrive in is not ours to choose.
     */
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 6_000 })

    expect(
      await orderRepository.recordRefund({
        stripePaymentIntentId: "pi_1",
        amountRefunded: 2_500,
      }),
    ).toBe("stale")

    expect(await stateOf(id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 6_000,
    })
  })

  it("will not undo a full refund with a stale partial one", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 10_000 })
    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 4_000 })

    expect(await stateOf(id)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
  })

  it("moves an order out of the pending state the dashboard left it in", async () => {
    const id = await anOrder(await aCheckout())
    await prisma.order.update({ where: { id }, data: { status: "refund_pending" } })

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 10_000 })

    expect(await stateOf(id)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
  })

  it("is unknown when no order was made for the payment", async () => {
    await anOrder(await aCheckout())

    expect(
      await orderRepository.recordRefund({
        stripePaymentIntentId: "pi_elsewhere",
        amountRefunded: 2_500,
      }),
    ).toBe("unknown")
  })

  it("touches only the order for that payment", async () => {
    const mine = await anOrder(await aCheckout())
    const other = await anOrder(await aCheckout(), { stripePaymentIntentId: "pi_2" })

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_2", amountRefunded: 10_000 })

    expect(await stateOf(other)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
    expect(await stateOf(mine)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })

  it("leaves what was charged alone", async () => {
    // The money that came in is a fact about the past. Only what went back
    // out is news.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    const row = await prisma.order.findUniqueOrThrow({
      where: { id },
      select: { total: true, subtotal: true, tax: true, shipping: true, discount: true },
    })

    expect(row).toStrictEqual({
      total: 10_000,
      subtotal: 8_000,
      tax: 1_500,
      shipping: 500,
      discount: 0,
    })
  })
})

/**
 * The two steps § Refunds takes before any money moves, and the one it
 * takes after.
 *
 * Reading is where authorization happens: a project has one owner in this
 * schema, so "Owner or Administrator on the owning project" and "verify the
 * order belongs to this project" are the same join, and somebody else's
 * order has to read as no order at all.
 *
 * Marking is where a race lives. Stripe often delivers `charge.refunded`
 * before the `refunds.create` response has been read, and a pending flag
 * written over a settled status would never clear.
 */
describe("the order a merchant may refund", () => {
  it("answers with everything a refund is asked with", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    expect(await orderRepository.findForRefund({ userId: fixture.userId }, id)).toStrictEqual({
      id,
      projectId: fixture.projectId,
      stripePaymentIntentId: "pi_1",
      stripeAccountId: "acct_merchant",
      currency: "GBP",
      total: 10_000,
      amountRefunded: 0,
      status: "paid",
    })
  })

  it("names the account the payment was taken on, not the one connected now", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await stripeConnectionRepository.connect(
      { userId: fixture.userId, projectId: fixture.projectId },
      {
        stripeAccountId: "acct_moved_to",
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        defaultCurrency: "gbp",
        country: "GB",
        capabilities: {},
        requirements: {},
      },
      NOW,
    )

    const found = await orderRepository.findForRefund({ userId: fixture.userId }, id)

    expect(found?.stripeAccountId).toBe("acct_merchant")
  })

  it("reports what has already come back", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordRefund({
      stripePaymentIntentId: "pi_1",
      amountRefunded: 2_500,
    })

    const found = await orderRepository.findForRefund({ userId: fixture.userId }, id)

    expect(found?.amountRefunded).toBe(2_500)
    expect(found?.status).toBe("partially_refunded")
  })

  it("is nothing when the order is another merchant's", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await createTenant()

    expect(await orderRepository.findForRefund(other, id)).toBeNull()
  })

  it("is nothing when there is no such order", async () => {
    const fixture = await aCheckout()
    await anOrder(fixture)

    expect(
      await orderRepository.findForRefund({ userId: fixture.userId }, "order_not_here"),
    ).toBeNull()
  })

  it("is nothing once the project is thrown away", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await prisma.project.update({
      where: { id: fixture.projectId },
      data: { deletedAt: NOW },
    })

    expect(await orderRepository.findForRefund({ userId: fixture.userId }, id)).toBeNull()
  })

  it("marks a paid order pending", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, 0)).toBe(
      "marked",
    )
    expect(await stateOf(id)).toStrictEqual({ status: "refund_pending", amountRefunded: 0 })
  })

  it("marks a partly refunded order pending again", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, 2_500)).toBe(
      "marked",
    )
    expect(await stateOf(id)).toStrictEqual({
      status: "refund_pending",
      amountRefunded: 2_500,
    })
  })

  it("leaves an order that is already pending pending", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.markRefundPending({ userId: fixture.userId }, id, 0)

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, 0)).toBe(
      "marked",
    )
    expect(await stateOf(id)).toStrictEqual({ status: "refund_pending", amountRefunded: 0 })
  })

  it("stands aside when the webhook got there first", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    // What the route read before it asked Stripe for 2,500 back.
    const seen = 0

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, seen)).toBe(
      "overtaken",
    )
    expect(await stateOf(id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 2_500,
    })
  })

  it("will not make a fully refunded order pending", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 10_000 })

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, 10_000)).toBe(
      "overtaken",
    )
    expect(await stateOf(id)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
  })

  it("marks nothing for another merchant", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await createTenant()

    expect(await orderRepository.markRefundPending(other, id, 0)).toBe("overtaken")
    expect(await stateOf(id)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })

  it("marks nothing for an order that is not there", async () => {
    const fixture = await aCheckout()
    await anOrder(fixture)

    expect(
      await orderRepository.markRefundPending({ userId: fixture.userId }, "order_not_here", 0),
    ).toBe("overtaken")
  })

  it("marks nothing once the project is thrown away", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await prisma.project.update({ where: { id: fixture.projectId }, data: { deletedAt: NOW } })

    expect(await orderRepository.markRefundPending({ userId: fixture.userId }, id, 0)).toBe(
      "overtaken",
    )
    expect(await stateOf(id)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })

  it("touches only the order it was given", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await anOrder(await aCheckout(fixture), { stripePaymentIntentId: "pi_2" })

    await orderRepository.markRefundPending({ userId: fixture.userId }, id, 0)

    expect(await stateOf(other)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })
})

describe("the dispute on an order", () => {
  it("flags it open when one is raised", async () => {
    const id = await anOrder(await aCheckout())

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "open",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("open")
  })

  it("records it won when the dispute closes that way", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "won",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("won")
  })

  it("records it lost when it closes the other way", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })
    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "lost" })

    expect(await disputeOf(id)).toBe("lost")
  })

  it("leaves no dispute behind when an inquiry closes without becoming one", async () => {
    // Stripe opens an inquiry through the same event a dispute arrives by.
    // One that closes with nothing behind it leaves the order undisputed,
    // which is neither won nor lost.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "none",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("none")
  })

  it("flags an order whose inquiry closed and whose dispute then arrived", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })
    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "none" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "open",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("open")
  })

  it("writes the same thing twice without calling it a conflict", async () => {
    // A redelivered event. It sets the values it already set, and refusing
    // it would make a duplicate look like a race.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "open",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("open")
  })

  it("will not reopen a dispute that was won", async () => {
    // A `created` redelivered after the dispute closed. The handler reads
    // the dispute's state rather than the event's name, so this is the
    // narrower case of two deliveries racing — and the row stays settled.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "won" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "open",
      }),
    ).toBe("stale")

    expect(await disputeOf(id)).toBe("won")
  })

  it("will not reopen one that was lost", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "lost" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "open",
      }),
    ).toBe("stale")

    expect(await disputeOf(id)).toBe("lost")
  })

  it("will not clear one that was settled", async () => {
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "lost" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "none",
      }),
    ).toBe("stale")

    expect(await disputeOf(id)).toBe("lost")
  })

  it("lets one settled outcome correct another", async () => {
    // A lost dispute that is later won on appeal closes a second time.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "lost" })

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_1",
        disputeStatus: "won",
      }),
    ).toBe("recorded")

    expect(await disputeOf(id)).toBe("won")
  })

  it("says nothing is known about a payment that has no order", async () => {
    await anOrder(await aCheckout())

    expect(
      await orderRepository.recordDispute({
        stripePaymentIntentId: "pi_somebody_else",
        disputeStatus: "open",
      }),
    ).toBe("unknown")
  })

  it("touches only the order the payment names", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await anOrder(await aCheckout(fixture), { stripePaymentIntentId: "pi_2" })

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(await disputeOf(id)).toBe("open")
    expect(await disputeOf(other)).toBe("none")
  })

  it("leaves the money alone", async () => {
    // A dispute is not a refund. The two statuses move independently, and a
    // disputed order has had nothing returned.
    const id = await anOrder(await aCheckout())

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(await stateOf(id)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })
})

describe("the evidence a merchant answers a dispute with", () => {
  it("gives back the order, what was bought and the page they saw", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id)

    expect(evidence).toStrictEqual({
      orderId: id,
      projectId: fixture.projectId,
      pageId: fixture.pageId,
      stripePaymentIntentId: "pi_1",
      stripeAccountId: "acct_merchant",
      currency: "GBP",
      total: 10_000,
      amountRefunded: 0,
      status: "paid",
      disputeStatus: "none",
      paidAt: expect.any(Date) as Date,
      ip: "203.0.113.4",
      userAgent: "A browser",
      formData: null,
      items: [
        {
          nodeId: "node_1",
          kind: "product",
          label: "A thing",
          quantity: 2,
          unitAmount: 4_000,
          amount: 8_000,
        },
        {
          nodeId: "node_2",
          kind: "shipping",
          label: "Post",
          quantity: 1,
          unitAmount: 500,
          amount: 500,
        },
      ],
      revision: {
        id: fixture.revisionId,
        number: 1,
        schema: { version: "1.0.0", nodes: {} },
        theme: {},
        symbols: {},
        schemaVersion: "1.0.0",
        rendererVersion: "1.0.0",
        contentHash: null,
        publishedAt: expect.any(Date) as Date,
      },
    })
  })

  it("gives the revision the customer saw, not the page as it is now", async () => {
    // The whole reason the revision travels with the order. An immutable
    // revision is what proves what was on the screen at the moment of
    // purchase, including the terms and the refund policy, which were nodes
    // on the page rather than columns anywhere.
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    const later = await revisionRepository.create(
      { userId: fixture.userId, projectId: fixture.projectId },
      {
        pageId: fixture.pageId,
        kind: "publish",
        schema: { version: "1.0.0", nodes: { changed: { type: "text" } } },
        theme: {},
        schemaVersion: "1.0.0",
        rendererVersion: "1.0.0",
        createdBy: "test",
      },
    )

    expect(later).not.toBeNull()

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id)

    expect(evidence?.revision.id).toBe(fixture.revisionId)
    expect(evidence?.revision.schema).toStrictEqual({ version: "1.0.0", nodes: {} })
  })

  it("gives back the two times a dispute is argued against", async () => {
    /*
     * Both read from the rows rather than asserted to be dates. A dispute
     * turns on when the customer paid and on what was published to them
     * before that, so a clock reading taken at assembly, or one time
     * standing in for the other, is evidence of nothing.
     */
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    const [order, revision] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id }, select: { createdAt: true } }),
      prisma.revision.findUniqueOrThrow({
        where: { id: fixture.revisionId },
        select: { createdAt: true },
      }),
    ])

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id)

    expect(evidence?.paidAt).toStrictEqual(order.createdAt)
    expect(evidence?.revision.publishedAt).toStrictEqual(revision.createdAt)
    expect(evidence?.revision.publishedAt.getTime()).toBeLessThan(
      (evidence?.paidAt ?? new Date(0)).getTime(),
    )
  })

  it("gives back the hash of what the revision holds", async () => {
    /*
     * What makes "this is the document they saw" checkable rather than
     * asserted. A revision carrying one has to be made rather than the
     * fixture's given one: revisions are immutable at the database, by the
     * trigger the append-only migration installs.
     */
    const fixture = await aCheckout()
    const second = await aCheckout(fixture)

    const hashed = await revisionRepository.create(
      { userId: fixture.userId, projectId: fixture.projectId },
      {
        pageId: second.pageId,
        kind: "publish",
        schema: { version: "1.0.0", nodes: {} },
        theme: {},
        schemaVersion: "1.0.0",
        rendererVersion: "1.0.0",
        createdBy: "test",
        contentHash: "sha256:abc",
      },
    )

    if (hashed === null) throw new Error("no revision")

    const id = await anOrder(second, {
      revisionId: hashed.id,
      stripePaymentIntentId: "pi_hashed",
    })

    expect(
      (await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id))?.revision
        .contentHash,
    ).toBe("sha256:abc")
  })

  it("keeps what was recorded while the customer was there", async () => {
    // Copied onto the order from the session at purchase, so a dispute
    // answered months later still has them.
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id)

    expect(evidence?.ip).toBe("203.0.113.4")
    expect(evidence?.userAgent).toBe("A browser")
    expect(evidence?.paidAt).toBeInstanceOf(Date)
  })

  it("reports where the dispute stands rather than asking for it", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })

    expect(
      (await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id))?.disputeStatus,
    ).toBe("open")
  })

  it("answers for an order nobody has disputed", async () => {
    /*
     * Assembling on `charge.dispute.created` would otherwise race the write
     * that flags the order, and a merchant arguing a refund wants the same
     * package. What to do about an undisputed order is the caller's.
     */
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    expect(
      (await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id))?.disputeStatus,
    ).toBe("none")
  })

  it("reports what has already come back on it", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id)

    expect(evidence?.amountRefunded).toBe(2_500)
    expect(evidence?.status).toBe("partially_refunded")
  })

  it("still answers after the project was deleted", async () => {
    /*
     * The one place this differs from `findForRefund`. A refund through a
     * thrown-away checkout is something Stripe's own dashboard can do; this
     * is not. Only we hold the revision the customer saw.
     */
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await prisma.project.update({ where: { id: fixture.projectId }, data: { deletedAt: NOW } })

    expect(
      (await orderRepository.findDisputeEvidence({ userId: fixture.userId }, id))?.orderId,
    ).toBe(id)
  })

  it("gives nothing for an order that belongs to somebody else", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await aCheckout()

    expect(await orderRepository.findDisputeEvidence({ userId: other.userId }, id)).toBeNull()
  })

  it("gives nothing for an order that is not there", async () => {
    const fixture = await aCheckout()

    await anOrder(fixture)

    expect(
      await orderRepository.findDisputeEvidence({ userId: fixture.userId }, "ord_nothing"),
    ).toBeNull()
  })

  it("gives back the order it was asked for", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)
    const other = await anOrder(await aCheckout(fixture), { stripePaymentIntentId: "pi_2" })

    const evidence = await orderRepository.findDisputeEvidence({ userId: fixture.userId }, other)

    expect(evidence?.orderId).toBe(other)
    expect(evidence?.stripePaymentIntentId).toBe("pi_2")
    expect(evidence?.orderId).not.toBe(id)
  })
})

describe("who to tell that an order was disputed", () => {
  it("gives the owner's address and enough to name the sale", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    const owner = await prisma.user.findUniqueOrThrow({
      where: { id: fixture.userId },
      select: { email: true },
    })

    expect(await orderRepository.findDisputeNotice("pi_1")).toStrictEqual({
      orderId: id,
      userId: fixture.userId,
      projectId: fixture.projectId,
      projectName: "P",
      pageTitle: "Checkout",
      email: owner.email,
      fullName: null,
      emailVerified: true,
      currency: "GBP",
      total: 10_000,
      amountRefunded: 0,
    })
  })

  it("names whose account it is, which is who an in-app notice is addressed to", async () => {
    // The address says where to write; this says who to tell in the product.
    const fixture = await aCheckout()
    await anOrder(fixture)

    expect((await orderRepository.findDisputeNotice("pi_1"))?.userId).toBe(fixture.userId)
  })

  it("gives the name they gave, when they gave one", async () => {
    const fixture = await aCheckout()

    await anOrder(fixture)
    await prisma.user.update({
      where: { id: fixture.userId },
      data: { fullName: "A Merchant" },
    })

    expect((await orderRepository.findDisputeNotice("pi_1"))?.fullName).toBe("A Merchant")
  })

  it("says when the address was never proven rather than refusing to answer", async () => {
    /*
     * An unverified address is not a channel to trust with somebody's
     * chargeback, but answering null would make an order that is ours
     * indistinguishable from one that is not, and the caller would log the
     * wrong thing about it.
     */
    const fixture = await aCheckout()

    await anOrder(fixture)
    await prisma.user.update({
      where: { id: fixture.userId },
      data: { emailVerifiedAt: null },
    })

    const notice = await orderRepository.findDisputeNotice("pi_1")

    expect(notice?.emailVerified).toBe(false)
    expect(notice?.email).not.toBe("")
  })

  it("reports what has already come back on the order", async () => {
    // A dispute on an order that was partly refunded is a different
    // conversation from one on an order that was not.
    const fixture = await aCheckout()

    await anOrder(fixture)
    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 2_500 })

    expect((await orderRepository.findDisputeNotice("pi_1"))?.amountRefunded).toBe(2_500)
  })

  it("still answers after the project was deleted", async () => {
    // A chargeback is money. A merchant who threw the checkout away is
    // still the one it is taken from.
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await prisma.project.update({ where: { id: fixture.projectId }, data: { deletedAt: NOW } })

    expect((await orderRepository.findDisputeNotice("pi_1"))?.orderId).toBe(id)
  })

  it("gives nothing for a payment we made no order for", async () => {
    await anOrder(await aCheckout())

    expect(await orderRepository.findDisputeNotice("pi_somebody_else")).toBeNull()
  })

  it("gives the owner of the order the payment names", async () => {
    const fixture = await aCheckout()

    await anOrder(fixture)

    const other = await aCheckout()

    await anOrder(other, { stripePaymentIntentId: "pi_2" })

    const owner = await prisma.user.findUniqueOrThrow({
      where: { id: other.userId },
      select: { email: true },
    })

    expect((await orderRepository.findDisputeNotice("pi_2"))?.email).toBe(owner.email)
  })
})

/**
 * Our half of § Reconciliation.
 *
 * The spec lists "our orders for the period" beside Stripe's charges, for
 * each connected account. Two things decide whether that listing can be
 * trusted. It must hold every order the account took in the window and no
 * other account's, because an order attributed to the wrong merchant is a
 * phantom order there and an orphan charge here. And it must say when it is
 * not all of them — a partial read of our side makes the charges behind the
 * missing orders look like charges nobody recorded, which is the alert that
 * pages on-call.
 */
describe("the orders one account took in a window", () => {
  const WINDOW = {
    start: new Date("2026-06-15T11:00:00.000Z"),
    end: new Date("2026-06-15T12:00:00.000Z"),
  }

  /** Moves an order to a moment, which `record` has no business accepting. */
  async function at(id: string, createdAt: Date): Promise<void> {
    await prisma.order.update({ where: { id }, data: { createdAt } })
  }

  it("gives back what the comparison needs about each order", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture, { stripePaymentIntentId: "pi_window" })

    await at(id, new Date("2026-06-15T11:30:00.000Z"))

    const listing = await orderRepository.findForReconciliation("acct_merchant", WINDOW)

    expect(listing.orders).toStrictEqual([
      {
        id,
        stripePaymentIntentId: "pi_window",
        currency: "GBP",
        total: 10_000,
        amountRefunded: 0,
      },
    ])
  })

  it("says nothing was left out when nothing was", async () => {
    const fixture = await aCheckout()

    await at(await anOrder(fixture), new Date("2026-06-15T11:30:00.000Z"))

    expect((await orderRepository.findForReconciliation("acct_merchant", WINDOW)).truncated).toBe(
      false,
    )
  })

  it("leaves out another merchant's orders", async () => {
    const mine = await aCheckout()
    const theirs = await aCheckout()

    await at(await anOrder(mine, { stripePaymentIntentId: "pi_mine" }), WINDOW.start)
    await at(
      await anOrder(theirs, {
        stripeAccountId: "acct_somebody_else",
        stripePaymentIntentId: "pi_theirs",
      }),
      WINDOW.start,
    )

    const listing = await orderRepository.findForReconciliation("acct_merchant", WINDOW)

    expect(listing.orders.map((order) => order.stripePaymentIntentId)).toStrictEqual(["pi_mine"])
  })

  it("includes an order at the moment the window opens", async () => {
    const fixture = await aCheckout()

    await at(await anOrder(fixture), WINDOW.start)

    expect(
      (await orderRepository.findForReconciliation("acct_merchant", WINDOW)).orders,
    ).toHaveLength(1)
  })

  it("excludes an order at the moment the window closes", async () => {
    const fixture = await aCheckout()

    await at(await anOrder(fixture), WINDOW.end)

    expect(
      (await orderRepository.findForReconciliation("acct_merchant", WINDOW)).orders,
    ).toStrictEqual([])
  })

  it("excludes an order from before the window", async () => {
    const fixture = await aCheckout()

    await at(await anOrder(fixture), new Date("2026-06-15T10:59:59.999Z"))

    expect(
      (await orderRepository.findForReconciliation("acct_merchant", WINDOW)).orders,
    ).toStrictEqual([])
  })

  it("gives them oldest first", async () => {
    const first = await aCheckout()
    const second = await aCheckout(first)
    const third = await aCheckout(first)

    await at(
      await anOrder(second, { stripePaymentIntentId: "pi_middle" }),
      new Date("2026-06-15T11:30:00.000Z"),
    )
    await at(
      await anOrder(third, { stripePaymentIntentId: "pi_last" }),
      new Date("2026-06-15T11:45:00.000Z"),
    )
    await at(
      await anOrder(first, { stripePaymentIntentId: "pi_first" }),
      new Date("2026-06-15T11:15:00.000Z"),
    )

    const listing = await orderRepository.findForReconciliation("acct_merchant", WINDOW)

    expect(listing.orders.map((order) => order.stripePaymentIntentId)).toStrictEqual([
      "pi_first",
      "pi_middle",
      "pi_last",
    ])
  })

  /*
   * A refunded order is still an order Stripe holds a charge for. Filtering
   * on status would turn one into a charge nobody recorded, which is the
   * loudest thing this job can say.
   */
  it("counts a refunded order, and reports what it says was refunded", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordRefund({ stripePaymentIntentId: "pi_1", amountRefunded: 10_000 })
    await at(id, new Date("2026-06-15T11:30:00.000Z"))

    const listing = await orderRepository.findForReconciliation("acct_merchant", WINDOW)

    expect(listing.orders).toStrictEqual([
      {
        id,
        stripePaymentIntentId: "pi_1",
        currency: "GBP",
        total: 10_000,
        amountRefunded: 10_000,
      },
    ])
  })

  it("counts a disputed order", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await orderRepository.recordDispute({ stripePaymentIntentId: "pi_1", disputeStatus: "open" })
    await at(id, new Date("2026-06-15T11:30:00.000Z"))

    expect(
      (await orderRepository.findForReconciliation("acct_merchant", WINDOW)).orders.map(
        (order) => order.id,
      ),
    ).toStrictEqual([id])
  })

  /*
   * Unlike `findForRefund`. The charge is on Stripe's side whatever became
   * of the checkout, so leaving the order out would not hide the payment,
   * only our record of it.
   */
  it("counts an order whose project was thrown away", async () => {
    const fixture = await aCheckout()
    const id = await anOrder(fixture)

    await at(id, new Date("2026-06-15T11:30:00.000Z"))
    await prisma.project.update({ where: { id: fixture.projectId }, data: { deletedAt: NOW } })

    expect(
      (await orderRepository.findForReconciliation("acct_merchant", WINDOW)).orders.map(
        (order) => order.id,
      ),
    ).toStrictEqual([id])
  })

  it("gives nothing for an account that took no money", async () => {
    const fixture = await aCheckout()

    await at(await anOrder(fixture), new Date("2026-06-15T11:30:00.000Z"))

    expect(
      await orderRepository.findForReconciliation("acct_never_connected", WINDOW),
    ).toStrictEqual({ orders: [], truncated: false })
  })
})

/**
 * The ceiling, which needs more orders than a fixture can build.
 *
 * Five thousand and one rows go in with one statement: a window this size is
 * not something a merchant reaches through the product, and the question
 * being asked is only whether the read stops and says so. Everything about
 * the rows but their count and their account is irrelevant to it.
 */
describe("a window with more orders than can be read", () => {
  const WINDOW = {
    start: new Date("2026-06-15T11:00:00.000Z"),
    end: new Date("2026-06-15T12:00:00.000Z"),
  }

  /** `count` orders for one account, a second apart from the window's start. */
  async function manyOrders(fixture: Fixture, account: string, count: number): Promise<void> {
    await prisma.$executeRawUnsafe(
      `
        INSERT INTO "Order" (
          id, "pageId", "revisionId", "stripeAccountId", "stripePaymentIntentId",
          currency, subtotal, total, "createdAt", "updatedAt"
        )
        SELECT
          'ord_' || $1 || '_' || n,
          $2, $3, $1,
          'pi_' || $1 || '_' || n,
          'GBP', 10000, 10000,
          $4::timestamp + (n * interval '1 millisecond'),
          $4::timestamp
        FROM generate_series(1, $5::int) AS n
      `,
      account,
      fixture.pageId,
      fixture.revisionId,
      WINDOW.start,
      count,
    )
  }

  it("reads the limit and says there is more", async () => {
    const fixture = await aCheckout()

    await manyOrders(fixture, "acct_busy", 5_001)

    const listing = await orderRepository.findForReconciliation("acct_busy", WINDOW)

    expect(listing.orders).toHaveLength(5_000)
    expect(listing.truncated).toBe(true)
  })

  /*
   * The row the read asks for beyond the limit is what tells these two
   * cases apart. Without it, a window holding exactly the limit would be
   * reported as a window that had been cut short, and a complete run would
   * be recorded as a failure.
   */
  it("reads a window holding exactly the limit without calling it cut short", async () => {
    const fixture = await aCheckout()

    await manyOrders(fixture, "acct_busy", 5_000)

    const listing = await orderRepository.findForReconciliation("acct_busy", WINDOW)

    expect(listing.orders).toHaveLength(5_000)
    expect(listing.truncated).toBe(false)
  })

  it("keeps the oldest of a window it could not finish", async () => {
    const fixture = await aCheckout()

    await manyOrders(fixture, "acct_busy", 5_001)

    const listing = await orderRepository.findForReconciliation("acct_busy", WINDOW)

    expect(listing.orders[0]?.stripePaymentIntentId).toBe("pi_acct_busy_1")
    expect(listing.orders.at(-1)?.stripePaymentIntentId).toBe("pi_acct_busy_5000")
  })
})
