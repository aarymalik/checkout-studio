import { beforeEach, describe, expect, it } from "vitest"

import { checkoutSessionRepository, couponRepository, orderRepository } from "../../src"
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
  projectId: string
  pageId: string
  revisionId: string
  sessionId: string
}

async function aCheckout(): Promise<Fixture> {
  counter += 1
  const tenant = await createTenant()
  const project = await projectRepository.create(tenant, {
    name: "P",
    slug: `p-${String(Date.now())}-${String(counter)}`,
  })
  const scoped = { ...tenant, projectId: project.id }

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
    projectId: project.id,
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
