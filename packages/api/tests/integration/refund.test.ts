import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { prisma, type TenantContext } from "@checkout-studio/database"

import { refundOrder } from "../../src/services/orders/refund"

/**
 * A merchant sending a customer's money back.
 *
 * docs/stripe-integration.md § Refunds, end to end against a real database
 * and a stubbed Stripe. Four things carry it: only the owner may refund,
 * over-refunding is refused before Stripe is asked, the order is marked
 * pending rather than settled, and a refund the webhook has already
 * confirmed is not written over.
 */

const KEY = "sk_test_platform"

let tenant: TenantContext & { userId: string; projectId: string }
/**
 * What the route hands over: a user and nothing else.
 *
 * There is no project id in `/api/orders/{id}/refund`, and the project is
 * reached from the order. Calling with one here would let the audit
 * repository's own fallback stand in for the project this writes, and the
 * entry would look right while naming nothing in production.
 */
let caller: TenantContext
let counter = 0

const fetchMock = vi.fn()

/** A fresh Response each call: a body can only be read once. */
function stripeAnswers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

function sent(): { form: URLSearchParams; headers: Headers } {
  const [, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]

  return { form: new URLSearchParams(String(init.body ?? "")), headers: new Headers(init.headers) }
}

const REFUND = { id: "re_1", object: "refund", status: "pending", amount: 2_500 }

interface OrderFixture {
  id: string
  projectId: string
  intentId: string
}

async function anOrder(
  overrides: { total?: number; amountRefunded?: number; status?: string } = {},
  owner: { userId: string; projectId: string } = tenant,
): Promise<OrderFixture> {
  counter += 1

  const page = await prisma.page.create({
    data: {
      projectId: owner.projectId,
      title: "Checkout",
      slug: `checkout-${String(Date.now())}-${String(counter)}`,
      draftSchema: {},
    },
  })

  const revision = await prisma.revision.create({
    data: {
      pageId: page.id,
      number: 1,
      kind: "publish",
      schema: {},
      theme: {},
      schemaVersion: "1.0.0",
      rendererVersion: "1.0.0",
      createdBy: "test",
    },
  })

  const order = await prisma.order.create({
    data: {
      pageId: page.id,
      revisionId: revision.id,
      stripeAccountId: "acct_merchant",
      stripePaymentIntentId: `pi_${String(counter)}`,
      currency: "GBP",
      subtotal: overrides.total ?? 10_000,
      total: overrides.total ?? 10_000,
      amountRefunded: overrides.amountRefunded ?? 0,
      ...(overrides.status === undefined ? {} : { status: overrides.status as "paid" }),
    },
  })

  return { id: order.id, projectId: owner.projectId, intentId: order.stripePaymentIntentId }
}

async function anotherMerchant(): Promise<{ userId: string; projectId: string }> {
  counter += 1
  const suffix = `${String(Date.now())}-${String(counter)}`

  const user = await prisma.user.create({
    data: {
      email: `other-${suffix}@example.test`,
      passwordHash: "fixture:no-password",
      emailVerifiedAt: new Date(),
    },
  })
  const project = await prisma.project.create({
    data: { userId: user.id, name: "Other", slug: `other-${suffix}` },
  })

  return { userId: user.id, projectId: project.id }
}

async function stateOf(id: string): Promise<{ status: string; amountRefunded: number }> {
  return prisma.order.findUniqueOrThrow({
    where: { id },
    select: { status: true, amountRefunded: true },
  })
}

async function auditFor(orderId: string) {
  return prisma.auditLog.findFirst({ where: { entityId: orderId } })
}

beforeEach(async () => {
  counter += 1
  const suffix = `${String(Date.now())}-${String(counter)}`

  await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" DISABLE TRIGGER USER`)
  await prisma.auditLog.deleteMany({})
  await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ENABLE TRIGGER USER`)
  await prisma.order.deleteMany({})
  await prisma.$executeRawUnsafe(`ALTER TABLE "Revision" DISABLE TRIGGER USER`)
  await prisma.revision.deleteMany({})
  await prisma.$executeRawUnsafe(`ALTER TABLE "Revision" ENABLE TRIGGER USER`)
  await prisma.page.deleteMany({})
  await prisma.project.deleteMany({})
  await prisma.user.deleteMany({})

  const user = await prisma.user.create({
    data: {
      email: `refund-${suffix}@example.test`,
      passwordHash: "fixture:no-password",
      emailVerifiedAt: new Date(),
    },
  })
  const project = await prisma.project.create({
    data: { userId: user.id, name: "Test", slug: `test-${suffix}` },
  })

  tenant = { userId: user.id, projectId: project.id }
  caller = { userId: user.id }

  fetchMock.mockReset()
  stripeAnswers(REFUND)
  vi.stubGlobal("fetch", fetchMock)
})

afterEach(async () => {
  vi.unstubAllGlobals()

  /*
   * Orders go before this file ends, not only before each of its tests.
   *
   * No api test before this one made one, so no other file's cleanup
   * deletes an order — and every one of them starts by deleting revisions,
   * which an order points at with a required foreign key. Left behind,
   * these would fail the next file's `beforeEach` rather than this file's
   * own tests.
   */
  await prisma.order.deleteMany({})
})

describe("a refund a merchant may make", () => {
  it("answers with the refund Stripe made", async () => {
    const order = await anOrder()

    expect(
      await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY }),
    ).toStrictEqual({
      ok: true,
      refundId: "re_1",
      amount: 2_500,
      status: "pending",
      marked: true,
    })
  })

  it("asks against the payment, on the merchant's own account", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(sent().form.get("payment_intent")).toBe(order.intentId)
    expect(sent().headers.get("stripe-account")).toBe("acct_merchant")
  })

  it("asks for everything outstanding when no amount is given", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id }, { secretKey: KEY })

    // Absent, not zero: Stripe reads a missing amount as all of it.
    expect(sent().form.has("amount")).toBe(false)
  })

  it("passes the reason on when there is one", async () => {
    const order = await anOrder()

    await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500, reason: "requested_by_customer" },
      { secretKey: KEY },
    )

    expect(sent().form.get("reason")).toBe("requested_by_customer")
  })

  it("marks the order pending rather than refunded", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    // § Refunds: the status is the webhook's to decide, not this answer's.
    expect(await stateOf(order.id)).toStrictEqual({
      status: "refund_pending",
      amountRefunded: 0,
    })
  })

  it("refunds what is left of a partly refunded order", async () => {
    const order = await anOrder({ amountRefunded: 7_500, status: "partially_refunded" })

    const result = await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500 },
      { secretKey: KEY },
    )

    expect(result.ok).toBe(true)
    expect(await stateOf(order.id)).toStrictEqual({
      status: "refund_pending",
      amountRefunded: 7_500,
    })
  })
})

describe("the key two requests share", () => {
  it("is the same for a request repeated before anything settles", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })
    const first = sent().headers.get("idempotency-key")

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(sent().headers.get("idempotency-key")).toBe(first)
  })

  it("changes once the webhook has moved what came back", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })
    const first = sent().headers.get("idempotency-key")

    await prisma.order.update({
      where: { id: order.id },
      data: { amountRefunded: 2_500, status: "partially_refunded" },
    })
    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(sent().headers.get("idempotency-key")).not.toBe(first)
  })

  it("differs between two amounts asked for at once", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })
    const first = sent().headers.get("idempotency-key")

    await refundOrder(caller, { orderId: order.id, amount: 1_000 }, { secretKey: KEY })

    expect(sent().headers.get("idempotency-key")).not.toBe(first)
  })

  it("tells a full refund apart from one that happens to be the whole total", async () => {
    const order = await anOrder()

    await refundOrder(caller, { orderId: order.id }, { secretKey: KEY })
    const all = sent().headers.get("idempotency-key")

    await refundOrder(caller, { orderId: order.id, amount: 10_000 }, { secretKey: KEY })

    expect(sent().headers.get("idempotency-key")).not.toBe(all)
  })

  it("is not shared between two orders", async () => {
    const mine = await anOrder()
    const other = await anOrder()

    await refundOrder(caller, { orderId: mine.id, amount: 2_500 }, { secretKey: KEY })
    const first = sent().headers.get("idempotency-key")

    await refundOrder(caller, { orderId: other.id, amount: 2_500 }, { secretKey: KEY })

    expect(sent().headers.get("idempotency-key")).not.toBe(first)
  })
})

describe("a refund that is refused", () => {
  it("is nothing when the order is another merchant's", async () => {
    const order = await anOrder({}, await anotherMerchant())

    expect(
      await refundOrder(caller, { orderId: order.id, amount: 100 }, { secretKey: KEY }),
    ).toStrictEqual({
      ok: false,
      reason: "not-found",
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("is nothing when there is no such order", async () => {
    await anOrder()

    expect(
      await refundOrder(caller, { orderId: "order_not_here", amount: 100 }, { secretKey: KEY }),
    ).toStrictEqual({ ok: false, reason: "not-found" })
  })

  it("refuses more than is left, before Stripe is asked", async () => {
    const order = await anOrder({ amountRefunded: 7_500, status: "partially_refunded" })

    expect(
      await refundOrder(caller, { orderId: order.id, amount: 2_501 }, { secretKey: KEY }),
    ).toStrictEqual({
      ok: false,
      reason: "too-much",
      outstanding: 2_500,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("allows exactly what is left", async () => {
    const order = await anOrder({ amountRefunded: 7_500, status: "partially_refunded" })

    const result = await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500 },
      { secretKey: KEY },
    )

    expect(result.ok).toBe(true)
  })

  it("refuses a full refund of an order with nothing outstanding", async () => {
    const order = await anOrder({ amountRefunded: 10_000, status: "refunded" })

    expect(await refundOrder(caller, { orderId: order.id }, { secretKey: KEY })).toStrictEqual({
      ok: false,
      reason: "too-much",
      outstanding: 0,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("leaves the order alone when a refusal happens", async () => {
    const order = await anOrder({ amountRefunded: 10_000, status: "refunded" })

    await refundOrder(caller, { orderId: order.id }, { secretKey: KEY })

    expect(await stateOf(order.id)).toStrictEqual({ status: "refunded", amountRefunded: 10_000 })
  })

  it("carries what Stripe said when Stripe says no", async () => {
    const order = await anOrder()
    stripeAnswers(
      {
        error: {
          code: "charge_already_refunded",
          message: "Charge ch_1 has already been refunded.",
        },
      },
      400,
    )

    expect(
      await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY }),
    ).toStrictEqual({
      ok: false,
      reason: "refused",
      status: 400,
      message: "Charge ch_1 has already been refunded.",
    })
  })

  it("does not mark an order pending for a refund that did not happen", async () => {
    const order = await anOrder()
    stripeAnswers({ error: { message: "No." } }, 400)

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(await stateOf(order.id)).toStrictEqual({ status: "paid", amountRefunded: 0 })
  })

  it("writes no audit entry for a refund that did not happen", async () => {
    const order = await anOrder()
    stripeAnswers({ error: { message: "No." } }, 400)

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(await auditFor(order.id)).toBeNull()
  })
})

describe("the webhook that gets there first", () => {
  it("is not written over", async () => {
    const order = await anOrder()

    // Stripe delivers `charge.refunded` while `refunds.create` is in flight.
    fetchMock.mockImplementation(async () => {
      await prisma.order.update({
        where: { id: order.id },
        data: { amountRefunded: 2_500, status: "partially_refunded" },
      })

      return new Response(JSON.stringify(REFUND), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })

    const result = await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500 },
      { secretKey: KEY },
    )

    expect(result).toMatchObject({ ok: true, marked: false })
    expect(await stateOf(order.id)).toStrictEqual({
      status: "partially_refunded",
      amountRefunded: 2_500,
    })
  })

  it("does not stop the audit entry being written", async () => {
    const order = await anOrder()

    fetchMock.mockImplementation(async () => {
      await prisma.order.update({
        where: { id: order.id },
        data: { amountRefunded: 2_500, status: "partially_refunded" },
      })

      return new Response(JSON.stringify(REFUND), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(await auditFor(order.id)).not.toBeNull()
  })
})

describe("the audit entry", () => {
  it("says who sent the money back, and how much", async () => {
    const order = await anOrder()

    await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500, reason: "requested_by_customer" },
      { secretKey: KEY },
    )

    expect(await auditFor(order.id)).toMatchObject({
      action: "order.refund.requested",
      entityType: "Order",
      entityId: order.id,
      projectId: tenant.projectId,
      actorId: tenant.userId,
      actorType: "user",
      metadata: {
        refundId: "re_1",
        amount: 2_500,
        currency: "GBP",
        refundedBefore: 0,
        reason: "requested_by_customer",
      },
    })
  })

  it("records what Stripe is sending, not what was asked for", async () => {
    const order = await anOrder()
    stripeAnswers({ ...REFUND, amount: 2_499 })

    await refundOrder(caller, { orderId: order.id, amount: 2_500 }, { secretKey: KEY })

    expect(await auditFor(order.id)).toMatchObject({ metadata: { amount: 2_499 } })
  })

  it("does not fail the refund when it cannot be written", async () => {
    const order = await anOrder()

    /*
     * Stripe has already moved the money by the time this runs. Answering
     * a merchant with a failure would have them press the button again.
     */
    const broken = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValue(new Error("the audit log is unreachable"))

    const result = await refundOrder(
      caller,
      { orderId: order.id, amount: 2_500 },
      { secretKey: KEY },
    )

    expect(result).toMatchObject({ ok: true, refundId: "re_1" })
    broken.mockRestore()
  })
})
