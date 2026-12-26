import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { notificationRepository, prisma } from "@checkout-studio/database"

import { listNotifications } from "../../src/services/notifications/list"
import { markNotificationsRead } from "../../src/services/notifications/read"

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

describe("marking them read", () => {
  it("answers with how many moved and what is left", async () => {
    await someNotices(userId, 3)

    const ids = (await notificationRepository.listFor(userId)).map((n) => n.id)

    expect(await markNotificationsRead({ userId }, ids.slice(0, 2))).toStrictEqual({
      read: 2,
      unread: 1,
    })
  })

  it("counts what is left after the write, not before it", async () => {
    await someNotices(userId, 2)

    const ids = (await notificationRepository.listFor(userId)).map((n) => n.id)

    expect(await markNotificationsRead({ userId }, ids)).toStrictEqual({ read: 2, unread: 0 })
  })

  it("reports no movement when they had already been read", async () => {
    // Another tab got there first. Ordinary, and information a bare success
    // would have thrown away.
    await someNotices(userId, 1)

    const ids = (await notificationRepository.listFor(userId)).map((n) => n.id)

    await markNotificationsRead({ userId }, ids)

    expect(await markNotificationsRead({ userId }, ids)).toStrictEqual({ read: 0, unread: 0 })
  })

  it("moves nothing of somebody else's, and says so", async () => {
    const other = await aUser()

    await someNotices(other, 1)

    const theirs = (await notificationRepository.listFor(other)).map((n) => n.id)

    expect(await markNotificationsRead({ userId }, theirs)).toStrictEqual({ read: 0, unread: 0 })
    expect(await notificationRepository.countUnread(other)).toBe(1)
  })

  it("leaves the list showing them, now read", async () => {
    /*
     * Marking one read does not remove it. A panel that dropped a notice the
     * moment somebody looked at it is the thing `listFor` deliberately avoids.
     */
    await someNotices(userId, 1)

    const ids = (await notificationRepository.listFor(userId)).map((n) => n.id)

    await markNotificationsRead({ userId }, ids)

    const answer = await listNotifications({ userId })

    expect(answer.notifications).toHaveLength(1)
    expect(answer.notifications[0]?.readAt).not.toBeNull()
    expect(answer.unread).toBe(0)
  })
})
