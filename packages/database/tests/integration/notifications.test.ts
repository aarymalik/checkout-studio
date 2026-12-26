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

describe("reading them back", () => {
  it("gives one person's notices, newest first", async () => {
    const userId = await aUser()

    const first = await notificationRepository.create({ userId, kind: "order.disputed" })
    const second = await notificationRepository.create({ userId, kind: "order.disputed" })

    /*
     * Both rows are written in the same millisecond often enough that
     * `createdAt` alone cannot order them, so the second is dated forward.
     * What is under test is the ordering, not the clock's resolution.
     */
    await prisma.notification.update({
      where: { id: second },
      data: { createdAt: new Date(Date.now() + 1_000) },
    })

    expect((await notificationRepository.listFor(userId)).map((n) => n.id)).toStrictEqual([
      second,
      first,
    ])
  })

  it("gives nobody else's", async () => {
    const [one, other] = [await aUser(), await aUser()]

    await notificationRepository.create({ userId: other, kind: "order.disputed" })

    expect(await notificationRepository.listFor(one)).toStrictEqual([])
  })

  it("carries what a reader needs to show and link to one", async () => {
    const userId = await aUser()

    const id = await notificationRepository.create({
      userId,
      kind: "order.disputed",
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
      metadata: { reason: "fraudulent" },
    })

    expect(await notificationRepository.listFor(userId)).toStrictEqual([
      {
        id,
        kind: "order.disputed",
        entityType: "Order",
        entityId: "ord_1",
        projectId: "prj_1",
        metadata: { reason: "fraudulent" },
        readAt: null,
        createdAt: expect.any(Date) as Date,
      },
    ])
  })

  it("gives read notices as well as unread ones", async () => {
    // A panel showing only the unread would lose a notice the moment
    // somebody looked at it.
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })
    const readAt = new Date()

    await prisma.notification.update({ where: { id }, data: { readAt } })

    expect(await notificationRepository.listFor(userId)).toStrictEqual([
      expect.objectContaining({ id, readAt }),
    ])
  })

  it("stops at the limit it was given", async () => {
    const userId = await aUser()

    for (const _ of [1, 2, 3]) {
      await notificationRepository.create({ userId, kind: "order.disputed" })
    }

    expect(await notificationRepository.listFor(userId, 2)).toHaveLength(2)
  })

  it("shows a screenful and no more by default", async () => {
    // Seeded directly: fifty-one rows through `create` is fifty-one round
    // trips to prove one number.
    const userId = await aUser()

    await prisma.notification.createMany({
      data: Array.from({ length: 51 }, () => ({ userId, kind: "order.disputed" })),
    })

    expect(await notificationRepository.listFor(userId)).toHaveLength(50)
  })
})

describe("how many are unread", () => {
  it("counts only what has not been read", async () => {
    const userId = await aUser()

    const read = await notificationRepository.create({ userId, kind: "order.disputed" })
    await notificationRepository.create({ userId, kind: "order.disputed" })

    await prisma.notification.update({ where: { id: read }, data: { readAt: new Date() } })

    expect(await notificationRepository.countUnread(userId)).toBe(1)
  })

  it("counts nobody else's", async () => {
    const [one, other] = [await aUser(), await aUser()]

    await notificationRepository.create({ userId: other, kind: "order.disputed" })

    expect(await notificationRepository.countUnread(one)).toBe(0)
  })

  it("counts past the length of the list", async () => {
    /*
     * Its own query rather than a count over `listFor`, which is capped: a
     * badge over a capped list would read fifty for ever.
     */
    const userId = await aUser()

    for (const _ of [1, 2, 3]) {
      await notificationRepository.create({ userId, kind: "order.disputed" })
    }

    expect(await notificationRepository.countUnread(userId)).toBe(3)
    expect(await notificationRepository.listFor(userId, 2)).toHaveLength(2)
  })

  it("is nothing when there is nothing", async () => {
    expect(await notificationRepository.countUnread(await aUser())).toBe(0)
  })
})

describe("marking them read", () => {
  it("marks the ones it was given and answers how many moved", async () => {
    const userId = await aUser()

    const one = await notificationRepository.create({ userId, kind: "order.disputed" })
    const two = await notificationRepository.create({ userId, kind: "order.disputed" })

    expect(await notificationRepository.markRead(userId, [one, two])).toBe(2)
    expect(await notificationRepository.countUnread(userId)).toBe(0)
  })

  it("leaves alone the ones it was not given", async () => {
    const userId = await aUser()

    const marked = await notificationRepository.create({ userId, kind: "order.disputed" })
    const left = await notificationRepository.create({ userId, kind: "order.disputed" })

    await notificationRepository.markRead(userId, [marked])

    expect((await prisma.notification.findUniqueOrThrow({ where: { id: left } })).readAt).toBeNull()
  })

  it("dates them, which is what readAt is for", async () => {
    const userId = await aUser()
    const before = new Date()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })

    await notificationRepository.markRead(userId, [id])

    const readAt = (await prisma.notification.findUniqueOrThrow({ where: { id } })).readAt

    expect(readAt).not.toBeNull()
    expect(readAt?.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000)
  })

  it("does not restamp one that was already read", async () => {
    /*
     * When it was *first* read is the only thing the timestamp is for, so a
     * second request naming it again must not move it.
     */
    const userId = await aUser()

    const id = await notificationRepository.create({ userId, kind: "order.disputed" })
    const first = new Date("2026-01-01T00:00:00.000Z")

    await prisma.notification.update({ where: { id }, data: { readAt: first } })

    expect(await notificationRepository.markRead(userId, [id])).toBe(0)
    expect((await prisma.notification.findUniqueOrThrow({ where: { id } })).readAt).toStrictEqual(
      first,
    )
  })

  it("counts what moved rather than what it was asked about", async () => {
    // A panel told two when it asked about three can tell that one had
    // already been read somewhere else.
    const userId = await aUser()

    const already = await notificationRepository.create({ userId, kind: "order.disputed" })
    const fresh = await notificationRepository.create({ userId, kind: "order.disputed" })

    await notificationRepository.markRead(userId, [already])

    expect(await notificationRepository.markRead(userId, [already, fresh, "ntf_nothing"])).toBe(1)
  })

  it("moves nothing of somebody else's", async () => {
    /*
     * The recipient is in the WHERE rather than checked first, so another
     * account's id moves nothing and says nothing about whether it exists.
     */
    const [one, other] = [await aUser(), await aUser()]

    const theirs = await notificationRepository.create({ userId: other, kind: "order.disputed" })

    expect(await notificationRepository.markRead(one, [theirs])).toBe(0)
    expect(
      (await prisma.notification.findUniqueOrThrow({ where: { id: theirs } })).readAt,
    ).toBeNull()
  })

  it("moves nothing for an id that does not exist", async () => {
    const userId = await aUser()

    expect(await notificationRepository.markRead(userId, ["ntf_nothing"])).toBe(0)
  })

  it("moves nothing when given nothing", async () => {
    const userId = await aUser()

    await notificationRepository.create({ userId, kind: "order.disputed" })

    expect(await notificationRepository.markRead(userId, [])).toBe(0)
    expect(await notificationRepository.countUnread(userId)).toBe(1)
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
