import { beforeEach, describe, expect, it } from "vitest"

import { CHECKOUT_SESSION_LIFETIME_MS, checkoutSessionRepository } from "../../src"
import { pageRepository } from "../../src/repositories/page"
import { projectRepository } from "../../src/repositories/project"
import { revisionRepository } from "../../src/repositories/revision"
import { createTenant, prisma, truncateAll } from "../helpers"

/**
 * One customer's attempt at one checkout.
 *
 * A session id is the whole of a customer's claim — holding one is the only
 * thing they present — so most of these are about what that claim is checked
 * against. A session opened on one page must not be spendable on another,
 * and one opened before a republish must not be carried into the revision
 * that replaced it.
 */

const NOW = new Date("2026-06-15T12:00:00.000Z")

let counter = 0

async function aRevision(): Promise<{
  tenant: Awaited<ReturnType<typeof createTenant>> & { projectId: string }
  pageId: string
  revisionId: string
}> {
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

  return { tenant: scoped, pageId: page.id, revisionId: revision.id }
}

beforeEach(truncateAll)

describe("opening one", () => {
  it("issues a session bound to the page and revision being served", async () => {
    const { pageId, revisionId } = await aRevision()

    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    expect(session.pageId).toBe(pageId)
    expect(session.revisionId).toBe(revisionId)
    expect(session.latestQuoteId).toBeNull()
  })

  it("expires it a day later", async () => {
    const { pageId, revisionId } = await aRevision()

    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    expect(session.expiresAt).toEqual(new Date(NOW.getTime() + CHECKOUT_SESSION_LIFETIME_MS))
    expect(CHECKOUT_SESSION_LIFETIME_MS).toBe(86_400_000)
  })

  it("keeps the evidence a dispute would need, when there is any", async () => {
    const { pageId, revisionId } = await aRevision()

    const session = await checkoutSessionRepository.open({
      pageId,
      revisionId,
      ip: "203.0.113.4",
      userAgent: "Mozilla/5.0",
      now: NOW,
    })

    const stored = await prisma.checkoutSession.findUnique({
      where: { id: session.id },
      select: { ip: true, userAgent: true },
    })

    expect(stored).toStrictEqual({ ip: "203.0.113.4", userAgent: "Mozilla/5.0" })
  })

  it("records nothing rather than something empty when there is none", async () => {
    const { pageId, revisionId } = await aRevision()

    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    const stored = await prisma.checkoutSession.findUnique({
      where: { id: session.id },
      select: { ip: true, userAgent: true },
    })

    expect(stored).toStrictEqual({ ip: null, userAgent: null })
  })
})

describe("finding one again", () => {
  it("resolves it for the page and revision it was opened on", async () => {
    const { pageId, revisionId } = await aRevision()
    const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    const found = await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: NOW })

    expect(found?.id).toBe(opened.id)
  })

  it("refuses to resolve it on another page, with its own revision held constant", async () => {
    /*
     * Both differing is not a test of either. Asking with this session's own
     * revision and somebody else's page leaves only the page check standing.
     */
    const first = await aRevision()
    const second = await aRevision()
    const opened = await checkoutSessionRepository.open({
      pageId: first.pageId,
      revisionId: first.revisionId,
      now: NOW,
    })

    expect(
      await checkoutSessionRepository.find(opened.id, {
        pageId: second.pageId,
        revisionId: first.revisionId,
        now: NOW,
      }),
    ).toBeNull()
  })

  it("resolves the session asked for, not whichever is lying about", async () => {
    const { pageId, revisionId } = await aRevision()
    const mine = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })
    const theirs = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    expect(mine.id).not.toBe(theirs.id)

    const found = await checkoutSessionRepository.find(theirs.id, { pageId, revisionId, now: NOW })

    expect(found?.id).toBe(theirs.id)
  })

  it("refuses to resolve it on another page", async () => {
    const first = await aRevision()
    const second = await aRevision()
    const opened = await checkoutSessionRepository.open({
      pageId: first.pageId,
      revisionId: first.revisionId,
      now: NOW,
    })

    expect(
      await checkoutSessionRepository.find(opened.id, {
        pageId: second.pageId,
        revisionId: second.revisionId,
        now: NOW,
      }),
    ).toBeNull()
  })

  it("refuses to carry it into the revision that replaced it", async () => {
    const { tenant, pageId, revisionId } = await aRevision()
    const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    // The merchant publishes again while the customer's tab is open.
    const republished = await revisionRepository.create(tenant, {
      pageId,
      kind: "publish",
      schema: { version: "1.0.0", nodes: {} },
      theme: {},
      schemaVersion: "1.0.0",
      rendererVersion: "1.0.0",
      createdBy: "test",
    })

    expect(republished?.id).not.toBe(revisionId)
    expect(
      await checkoutSessionRepository.find(opened.id, {
        pageId,
        revisionId: republished?.id ?? "",
        now: NOW,
      }),
    ).toBeNull()

    // And still resolves against the revision it was actually opened on.
    expect(
      await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: NOW }),
    ).not.toBeNull()
  })

  it("refuses one that has run out", async () => {
    const { pageId, revisionId } = await aRevision()
    const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    const after = new Date(NOW.getTime() + CHECKOUT_SESSION_LIFETIME_MS + 1)

    expect(
      await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: after }),
    ).toBeNull()
  })

  it("resolves one on the stroke of its expiry, as a quote's reading does", async () => {
    const { pageId, revisionId } = await aRevision()
    const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    const justBefore = new Date(NOW.getTime() + CHECKOUT_SESSION_LIFETIME_MS - 1)
    const exactly = new Date(NOW.getTime() + CHECKOUT_SESSION_LIFETIME_MS)

    expect(
      await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: justBefore }),
    ).not.toBeNull()
    expect(
      await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: exactly }),
    ).not.toBeNull()
  })

  it.each(["processing", "completed", "abandoned", "expired"] as const)(
    "refuses one that is %s, because its cart is no longer open to pricing",
    async (status) => {
      const { pageId, revisionId } = await aRevision()
      const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })
      await prisma.checkoutSession.update({ where: { id: opened.id }, data: { status } })

      expect(
        await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: NOW }),
      ).toBeNull()
    },
  )

  it("returns nothing for an id nobody issued", async () => {
    const { pageId, revisionId } = await aRevision()

    expect(
      await checkoutSessionRepository.find("cs_invented", { pageId, revisionId, now: NOW }),
    ).toBeNull()
    expect(await checkoutSessionRepository.find("", { pageId, revisionId, now: NOW })).toBeNull()
  })
})

describe("recording the quote it was last given", () => {
  it("remembers the newest, so intent creation can refuse an older one", async () => {
    const { pageId, revisionId } = await aRevision()
    const opened = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    await checkoutSessionRepository.recordQuote(opened.id, "qt_1")
    await checkoutSessionRepository.recordQuote(opened.id, "qt_2")

    const found = await checkoutSessionRepository.find(opened.id, { pageId, revisionId, now: NOW })

    expect(found?.latestQuoteId).toBe("qt_2")
  })
})

describe("the payment a session is being paid by", () => {
  const QUOTE = {
    quoteId: "qt_1",
    signature: "sig",
    currency: "GBP",
    total: 10_000,
    lineItems: [{ nodeId: "node_1", label: "A thing", quantity: 1, unitAmount: 10_000 }],
  }

  it("is recorded with the price that was quoted", async () => {
    const { pageId, revisionId } = await aRevision()
    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    await checkoutSessionRepository.recordIntent(session.id, "pi_1", QUOTE)

    expect(await checkoutSessionRepository.findByIntent("pi_1")).toStrictEqual({
      id: session.id,
      pageId,
      revisionId,
      quote: QUOTE,
    })
  })

  it("is not found by an intent nobody paid with", async () => {
    expect(await checkoutSessionRepository.findByIntent("pi_nothing")).toBeNull()
  })

  it("is found after the session has expired", async () => {
    /*
     * A payment that succeeded is a fact about money. A session that has
     * since expired still has to be able to explain one, or a webhook
     * arriving after a day would have nothing to build an order from.
     */
    const { pageId, revisionId } = await aRevision()
    const session = await checkoutSessionRepository.open({
      pageId,
      revisionId,
      now: new Date(NOW.getTime() - CHECKOUT_SESSION_LIFETIME_MS * 2),
    })

    await checkoutSessionRepository.recordIntent(session.id, "pi_1", QUOTE)

    expect(await checkoutSessionRepository.findByIntent("pi_1")).not.toBeNull()
  })

  it("is found after the session has been completed", async () => {
    const { pageId, revisionId } = await aRevision()
    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })
    await checkoutSessionRepository.recordIntent(session.id, "pi_1", QUOTE)
    await prisma.checkoutSession.update({
      where: { id: session.id },
      data: { status: "completed" },
    })

    expect(await checkoutSessionRepository.findByIntent("pi_1")).not.toBeNull()
  })

  it("belongs to one session only", async () => {
    // Two sessions claiming one intent would be two orders for one payment,
    // which the Order constraint would refuse far too late to say anything
    // useful about why.
    const first = await aRevision()
    const second = await aRevision()
    const one = await checkoutSessionRepository.open({ ...first, now: NOW })
    const two = await checkoutSessionRepository.open({ ...second, now: NOW })

    await checkoutSessionRepository.recordIntent(one.id, "pi_1", QUOTE)

    await expect(checkoutSessionRepository.recordIntent(two.id, "pi_1", QUOTE)).rejects.toThrow()
  })

  it("has no quote until a payment is started", async () => {
    const { pageId, revisionId } = await aRevision()
    await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    const row = await prisma.checkoutSession.findFirst({ where: { pageId } })

    expect(row?.quote).toBeNull()
  })
})

describe("where an attempt stands", () => {
  const QUOTE = { quoteId: "qt_1", currency: "GBP", total: 10_000 }

  /** A session with an intent on it, at the status a payment event finds it. */
  async function paying(status: "open" | "processing" | "abandoned" | "completed" | "expired") {
    const { pageId, revisionId } = await aRevision()
    const session = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    await checkoutSessionRepository.recordIntent(session.id, "pi_1", QUOTE)

    if (status !== "open") {
      await prisma.checkoutSession.update({ where: { id: session.id }, data: { status } })
    }

    return session
  }

  async function statusOf(id: string): Promise<string> {
    const row = await prisma.checkoutSession.findUniqueOrThrow({
      where: { id },
      select: { status: true },
    })

    return row.status
  }

  it("becomes pending when the bank asks the customer to verify", async () => {
    const session = await paying("open")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "processing")).toBe("recorded")
    expect(await statusOf(session.id)).toBe("processing")
  })

  it("reopens when a pending attempt fails", async () => {
    /*
     * A declined card is not the end of a checkout. The intent stays
     * confirmable and the customer reaches for another card, so the session
     * has to be quotable again — `find` resolves `open` and nothing else.
     */
    const session = await paying("processing")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "open")).toBe("recorded")
    expect(await statusOf(session.id)).toBe("open")
  })

  it("stays open when an attempt that was never pending fails", async () => {
    const session = await paying("open")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "open")).toBe("recorded")
    expect(await statusOf(session.id)).toBe("open")
  })

  it("is abandoned when the intent is canceled", async () => {
    const session = await paying("open")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "abandoned")).toBe("recorded")
    expect(await statusOf(session.id)).toBe("abandoned")
  })

  it("will not reopen a session that has been paid", async () => {
    /*
     * The one that matters. Stripe delivers a failed and a succeeded event
     * for the same intent when a retry on it goes through, and the order
     * the two handlers run in is not ours to choose. A paid session that
     * reopened would be quotable again with an order already against it.
     */
    const session = await paying("completed")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "open")).toBe("decided")
    expect(await statusOf(session.id)).toBe("completed")
  })

  it("will not revive a session the clock closed", async () => {
    const session = await paying("expired")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "open")).toBe("decided")
    expect(await statusOf(session.id)).toBe("expired")
  })

  it("will not move one that was already abandoned", async () => {
    // Stripe does not revive a canceled intent, so nothing that arrives
    // afterwards is news about this attempt.
    const session = await paying("abandoned")

    expect(await checkoutSessionRepository.recordAttempt("pi_1", "processing")).toBe("decided")
    expect(await statusOf(session.id)).toBe("abandoned")
  })

  it("is unknown when no session is being paid by the intent", async () => {
    // A merchant's own account is theirs to take payments on, and those
    // events arrive on our endpoint looking exactly like ours.
    await paying("open")

    expect(await checkoutSessionRepository.recordAttempt("pi_elsewhere", "open")).toBe("unknown")
  })

  it("moves only the session paying with that intent", async () => {
    const other = await paying("open")
    const { pageId, revisionId } = await aRevision()
    const mine = await checkoutSessionRepository.open({ pageId, revisionId, now: NOW })

    await checkoutSessionRepository.recordIntent(mine.id, "pi_2", QUOTE)

    expect(await checkoutSessionRepository.recordAttempt("pi_2", "abandoned")).toBe("recorded")
    expect(await statusOf(mine.id)).toBe("abandoned")
    expect(await statusOf(other.id)).toBe("open")
  })

  it("leaves the quote it was priced at alone", async () => {
    // The order a later success builds is made of these, and a failed
    // attempt is not a reason to forget what the customer agreed to.
    const session = await paying("open")

    await checkoutSessionRepository.recordAttempt("pi_1", "processing")

    expect(await checkoutSessionRepository.findByIntent("pi_1")).toStrictEqual({
      id: session.id,
      pageId: session.pageId,
      revisionId: session.revisionId,
      quote: QUOTE,
    })
  })
})
