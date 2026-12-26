import { beforeEach, describe, expect, it } from "vitest"
import { createTenant, prisma, truncateAll } from "../helpers"
import { notificationRepository } from "../../src/repositories/notification"

/**
 * The half of a notice that is not an email.
 *
 * What matters about the row: it is addressed to one person, it starts
 * unread, it carries enough to link to whatever happened, and it outlives the
 * project it happened under — which is the whole reason `projectId` has no
 * foreign key.
 */

beforeEach(truncateAll)

async function aUser(): Promise<string> {
  return (await createTenant()).userId
}

describe("recording a notice", () => {
  it("addresses it to one person and starts it unread", async () => {
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    expect(await prisma.notification.findUniqueOrThrow({ where: { id } })).toMatchObject({
      userId,
      kind: "order.disputed",
      readAt: null,
    })
  })

  it("answers with the id it wrote", async () => {
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    expect(id).toMatch(/^c/)
    expect(await prisma.notification.count({ where: { id } })).toBe(1)
  })

  it("carries what it is about, so a reader can link to it", async () => {
    const userId = await aUser()

    const id = await notificationRepository.create({
      userId,
      kind: "order.disputed",
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
    })

    expect(await prisma.notification.findUniqueOrThrow({ where: { id } })).toMatchObject({
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
    })
  })

  it("keeps the facts a rendered notice needs", async () => {
    const userId = await aUser()

    const id = await notificationRepository.create({
      userId,
      kind: "order.disputed",
      metadata: { reason: "fraudulent", total: 10_000, currency: "GBP" },
    })

    const notice = await prisma.notification.findUniqueOrThrow({ where: { id } })

    expect(notice.metadata).toStrictEqual({
      reason: "fraudulent",
      total: 10_000,
      currency: "GBP",
    })
  })

  it("leaves out what it is not about, rather than saying it is about nothing", async () => {
    /*
     * Null, not an empty string. A reader deciding whether to render a link
     * asks whether there is an entity, and `""` would answer yes — the same
     * distinction `Order.formData` keeps between "nothing was asked" and
     * "they answered nothing".
     */
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    expect(await prisma.notification.findUniqueOrThrow({ where: { id } })).toMatchObject({
      entityType: null,
      entityId: null,
      projectId: null,
    })
  })

  it("holds an empty object when there is nothing to say beyond the kind", async () => {
    // Not null. A reader indexes into it, and "no facts" is an empty set of
    // them rather than the absence of the idea.
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    expect((await prisma.notification.findUniqueOrThrow({ where: { id } })).metadata).toStrictEqual(
      {},
    )
  })

  it("dates it, so a list can be newest first", async () => {
    const userId = await aUser()
    const before = new Date()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    const notice = await prisma.notification.findUniqueOrThrow({ where: { id } })

    expect(notice.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000)
    expect(notice.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000)
  })

  it("keeps one person's notices off another's", async () => {
    const [one, other] = [await aUser(), await aUser()]

    await notificationRepository.create({ userId: one, kind: "order.disputed" })

    expect(await prisma.notification.count({ where: { userId: other } })).toBe(0)
    expect(await prisma.notification.count({ where: { userId: one } })).toBe(1)
  })
})

describe("what a notice outlives", () => {
  it("survives the project it happened under", async () => {
    /*
     * `projectId` carries no foreign key on purpose. A notice is about what
     * happened, and deleting a project does not unhappen it — the same reason
     * the dispute lookups answer for a deleted project.
     */
    const tenant = await createTenant()
    const project = await prisma.project.create({
      data: { userId: tenant.userId, name: "Pottery", slug: "pottery" },
    })

    const id = await notificationRepository.create({
      userId: tenant.userId,
      kind: "order.disputed",
      projectId: project.id,
    })

    await prisma.project.delete({ where: { id: project.id } })

    expect((await prisma.notification.findUniqueOrThrow({ where: { id } })).projectId).toBe(
      project.id,
    )
  })

  it("goes when the person it was for goes", async () => {
    // A notice addressed to an account that no longer exists is not a record
    // of anything, which is why this one cascades and the audit entry does not.
    const userId = await aUser()

    await notificationRepository.create({ userId, kind: "order.disputed" })
    await prisma.user.delete({ where: { id: userId } })

    expect(await prisma.notification.count({ where: { userId } })).toBe(0)
  })

  it("refuses a notice for somebody who does not exist", async () => {
    await expect(
      notificationRepository.create({ userId: "user_nobody", kind: "order.disputed" }),
    ).rejects.toThrow()
  })
})
