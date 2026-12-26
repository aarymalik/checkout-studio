import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { notificationRepository, prisma } from "@checkout-studio/database"

import { listNotifications } from "../../src/services/notifications/list"

/**
 * What one person has been told.
 *
 * Against a real database, because what is worth testing here is that the two
 * questions are answered independently: the list is capped and the count is
 * not, and nothing of anybody else's appears in either.
 */

let userId = ""
let counter = 0

async function aUser(): Promise<string> {
  counter += 1

  const user = await prisma.user.create({
    data: {
      email: `notices-${String(Date.now())}-${String(counter)}@example.test`,
      passwordHash: "fixture:no-password",
      emailVerifiedAt: new Date(),
    },
  })

  return user.id
}

async function someNotices(forUser: string, count: number): Promise<void> {
  await prisma.notification.createMany({
    data: Array.from({ length: count }, () => ({ userId: forUser, kind: "order.disputed" })),
  })
}

beforeEach(async () => {
  await prisma.notification.deleteMany({})
  await prisma.user.deleteMany({})

  userId = await aUser()
})

afterEach(async () => {
  // Everything this file made goes before it ends. A notification pins the
  // user it names, and the next run begins by deleting users.
  await prisma.notification.deleteMany({})
  await prisma.user.deleteMany({})
})

describe("what one person has been told", () => {
  it("answers with their notices and how many are unread", async () => {
    await someNotices(userId, 3)

    expect(await listNotifications({ userId })).toMatchObject({ unread: 3 })
    expect((await listNotifications({ userId })).notifications).toHaveLength(3)
  })

  it("answers with nothing when nothing has happened", async () => {
    expect(await listNotifications({ userId })).toStrictEqual({ notifications: [], unread: 0 })
  })

  it("counts past the end of the list", async () => {
    /*
     * The reason the count is its own query. A badge built from the length of
     * a capped list reads fifty for ever once somebody has fifty-one unread.
     */
    await someNotices(userId, 51)

    const answer = await listNotifications({ userId })

    expect(answer.notifications).toHaveLength(50)
    expect(answer.unread).toBe(51)
  })

  it("does not count what has been read", async () => {
    await someNotices(userId, 3)

    const [first] = await notificationRepository.listFor(userId)

    await prisma.notification.update({
      where: { id: first?.id ?? "" },
      data: { readAt: new Date() },
    })

    const answer = await listNotifications({ userId })

    expect(answer.unread).toBe(2)
    expect(answer.notifications).toHaveLength(3)
  })

  it("answers for the signed-in account and nobody else", async () => {
    const other = await aUser()

    await someNotices(other, 4)
    await someNotices(userId, 1)

    expect(await listNotifications({ userId })).toMatchObject({ unread: 1 })
    expect((await listNotifications({ userId })).notifications).toHaveLength(1)
  })

  it("carries what a reader needs to show one", async () => {
    const id = await notificationRepository.create({
      userId,
      kind: "order.disputed",
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
      metadata: { reason: "fraudulent", total: 10_000 },
    })

    expect((await listNotifications({ userId })).notifications[0]).toStrictEqual({
      id,
      kind: "order.disputed",
      entityType: "Order",
      entityId: "ord_1",
      projectId: "prj_1",
      metadata: { reason: "fraudulent", total: 10_000 },
      readAt: null,
      createdAt: expect.any(Date) as Date,
    })
  })
})
