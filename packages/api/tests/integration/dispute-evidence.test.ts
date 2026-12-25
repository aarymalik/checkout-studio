import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { auditRepository, prisma, type TenantContext } from "@checkout-studio/database"

import { assembleDisputeEvidence } from "../../src/services/orders/evidence"

/**
 * Everything a merchant needs to answer a chargeback.
 *
 * docs/stripe-integration.md § Disputes, against a real database. Three
 * things carry it: only the owner may read it, the package is the page as it
 * was published rather than as it is now, and pulling it leaves an entry
 * behind without the entry being able to withhold it.
 */

let tenant: TenantContext & { userId: string; projectId: string }
/**
 * What the route hands over: a user and nothing else.
 *
 * There is no project id in the path — the project is reached from the
 * order — so a project id here would let the audit repository's own fallback
 * stand in for the one this writes, and the entry would look right while
 * naming nothing in production.
 */
let caller: TenantContext
let counter = 0

interface OrderFixture {
  id: string
  pageId: string
  projectId: string
  revisionId: string
}

async function anOrder(
  overrides: { disputeStatus?: string; formData?: object } = {},
  owner: { userId: string; projectId: string } = tenant,
): Promise<OrderFixture> {
  counter += 1

  const page = await prisma.page.create({
    data: {
      projectId: owner.projectId,
      title: "Beginner's kiln",
      slug: `kiln-${String(Date.now())}-${String(counter)}`,
      draftSchema: { moved: "on" },
    },
  })

  const revision = await prisma.revision.create({
    data: {
      pageId: page.id,
      number: 3,
      kind: "publish",
      schema: { as: "published" },
      theme: { tone: "calm" },
      symbols: { reused: true },
      schemaVersion: "1.2.0",
      rendererVersion: "2.0.0",
      contentHash: "sha256:abc",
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
      subtotal: 10_000,
      total: 10_000,
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      ...(overrides.formData === undefined ? {} : { formData: overrides.formData }),
      ...(overrides.disputeStatus === undefined
        ? {}
        : { disputeStatus: overrides.disputeStatus as "open" }),
      items: {
        create: [
          {
            nodeId: "node_1",
            kind: "product",
            label: "Kiln",
            quantity: 1,
            unitAmount: 10_000,
            amount: 10_000,
          },
        ],
      },
    },
  })

  return { id: order.id, pageId: page.id, projectId: owner.projectId, revisionId: revision.id }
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
      email: `evidence-${suffix}@example.test`,
      passwordHash: "fixture:no-password",
      emailVerifiedAt: new Date(),
    },
  })
  const project = await prisma.project.create({
    data: { userId: user.id, name: "Pottery", slug: `pottery-${suffix}` },
  })

  tenant = { userId: user.id, projectId: project.id }
  caller = { userId: user.id }
})

afterEach(async () => {
  vi.restoreAllMocks()

  /*
   * Everything this file made goes before it ends, not only before each of
   * its tests.
   *
   * What is left behind outlives the run: the next one begins with
   * accounts.test.ts deleting users, and a user cannot go while anything
   * still points at them. The audit entry is the one that matters, because
   * that table is append-only and so nothing else deletes it — a single row
   * naming an actor fails two hundred tests in a file that did nothing
   * wrong, saying only "foreign key constraint violated".
   *
   * Deleted in the order the keys point, which is why both triggers come
   * off: the append-only migration forbids a delete on either table.
   */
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
})

describe("the package a merchant can answer with", () => {
  it("gathers the order, the page and what the customer submitted", async () => {
    const order = await anOrder({ formData: { email: "buyer@example.test" } })

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok).toBe(true)
    expect(result.ok && result.evidence).toMatchObject({
      orderId: order.id,
      projectId: order.projectId,
      pageId: order.pageId,
      stripePaymentIntentId: expect.stringContaining("pi_"),
      stripeAccountId: "acct_merchant",
      currency: "GBP",
      total: 10_000,
      amountRefunded: 0,
      status: "paid",
      disputeStatus: "none",
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      formData: { email: "buyer@example.test" },
    })
  })

  it("carries the page as it was published, not as it is now", async () => {
    // The draft says `{ moved: "on" }`. Immutability is what makes this
    // evidence rather than an account of what the page says today.
    const order = await anOrder()

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok && result.evidence.revision).toMatchObject({
      id: order.revisionId,
      number: 3,
      schema: { as: "published" },
      theme: { tone: "calm" },
      symbols: { reused: true },
      schemaVersion: "1.2.0",
      rendererVersion: "2.0.0",
      contentHash: "sha256:abc",
    })
  })

  it("carries each line of what was bought, frozen at purchase time", async () => {
    const order = await anOrder()

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok && result.evidence.items).toStrictEqual([
      {
        nodeId: "node_1",
        kind: "product",
        label: "Kiln",
        quantity: 1,
        unitAmount: 10_000,
        amount: 10_000,
      },
    ])
  })

  it("reports when the customer paid, which is what a dispute is argued against", async () => {
    const order = await anOrder()
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { createdAt: true },
    })

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok && result.evidence.paidAt).toStrictEqual(row.createdAt)
  })

  it("answers for an order nobody has disputed", async () => {
    /*
     * An inquiry can be answered before the row ever says `open`, and a
     * merchant refused their own order's record because a webhook has not
     * landed yet could do nothing about it.
     */
    const order = await anOrder()

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok && result.evidence.disputeStatus).toBe("none")
  })

  it("reports the state a disputed order is in", async () => {
    const order = await anOrder({ disputeStatus: "open" })

    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok && result.evidence.disputeStatus).toBe("open")
  })
})

describe("who may read it", () => {
  it("refuses an order belonging to another merchant", async () => {
    const order = await anOrder({}, await anotherMerchant())

    expect(await assembleDisputeEvidence(caller, order.id)).toStrictEqual({
      ok: false,
      reason: "not-found",
    })
  })

  it("refuses an order that does not exist", async () => {
    expect(await assembleDisputeEvidence(caller, "ord_nothing")).toStrictEqual({
      ok: false,
      reason: "not-found",
    })
  })

  it("writes no audit entry for an order it refused", async () => {
    const order = await anOrder({}, await anotherMerchant())

    await assembleDisputeEvidence(caller, order.id)

    expect(await auditFor(order.id)).toBeNull()
  })
})

describe("the entry it leaves behind", () => {
  it("records who pulled the package, against the project that owns it", async () => {
    const order = await anOrder({ disputeStatus: "open" })

    await assembleDisputeEvidence(caller, order.id)

    expect(await auditFor(order.id)).toMatchObject({
      action: "order.dispute.evidence_assembled",
      entityType: "Order",
      entityId: order.id,
      projectId: order.projectId,
      actorId: tenant.userId,
      metadata: {
        revisionId: order.revisionId,
        revisionNumber: 3,
        disputeStatus: "open",
        items: 1,
      },
    })
  })

  it("still answers when the entry cannot be written", async () => {
    /*
     * The opposite of what a refund does, and for the opposite reason.
     * There the money has already moved and the entry is what somebody
     * reconciles from; here nothing has moved, the deadline is the point,
     * and a merchant locked out of their own evidence by an audit write is
     * the worse failure.
     */
    vi.spyOn(auditRepository, "record").mockRejectedValue(new Error("audit is down"))

    const order = await anOrder()
    const result = await assembleDisputeEvidence(caller, order.id)

    expect(result.ok).toBe(true)
    expect(await auditFor(order.id)).toBeNull()
  })

  it("keeps out of the log what the customer wrote", async () => {
    /*
     * The log is kept for seven years, which is longer than the record the
     * address came from. Copying it here would quietly extend its retention.
     */
    const order = await anOrder({ formData: { email: "buyer@example.test" } })

    await assembleDisputeEvidence(caller, order.id)

    const entry = await auditFor(order.id)

    expect(JSON.stringify(entry)).not.toContain("buyer@example.test")
    expect(JSON.stringify(entry)).not.toContain("203.0.113.7")
  })
})
