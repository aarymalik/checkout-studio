import { beforeEach, describe, expect, it, vi } from "vitest"

import type { StripeEvent } from "../event"

/**
 * Keeping what a merchant can do up to date.
 *
 * One property carries this: what gets stored is what Stripe says now, not
 * what the event said when it was sent. That is what makes two updates
 * arriving backwards harmless, and it is the only thing worth testing twice.
 */

const KEY = "sk_test_platform"
const NOW = new Date("2026-06-15T12:00:00.000Z")

const { syncAccount } = vi.hoisted(() => ({ syncAccount: vi.fn() }))

vi.mock("@checkout-studio/database", () => ({
  stripeConnectionRepository: { syncAccount },
}))

const { handleAccountUpdated } = await import("./account")

const fetchMock = vi.fn()
vi.stubGlobal("fetch", fetchMock)

/** The account as Stripe describes it when asked. */
function answers(body: unknown, status = 200): void {
  fetchMock.mockImplementation(
    () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  )
}

const CURRENT = {
  id: "acct_merchant",
  charges_enabled: true,
  payouts_enabled: true,
  details_submitted: true,
  default_currency: "gbp",
  country: "GB",
  capabilities: { card_payments: "active" },
  requirements: { currently_due: [] },
}

function event(overrides: Partial<StripeEvent> = {}): StripeEvent {
  return {
    id: "evt_1",
    type: "account.updated",
    account: "acct_merchant",
    payload: { id: "evt_1", data: { object: CURRENT } },
    createdAt: new Date("2026-06-15T12:00:00.000Z"),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  answers(CURRENT)
  syncAccount.mockResolvedValue(1)
})

describe("handleAccountUpdated", () => {
  it("stores what the account can do", async () => {
    await handleAccountUpdated(event(), { secretKey: KEY, now: NOW })

    expect(syncAccount).toHaveBeenCalledWith(
      {
        stripeAccountId: "acct_merchant",
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        defaultCurrency: "gbp",
        country: "GB",
        capabilities: { card_payments: "active" },
        requirements: { currently_due: [] },
      },
      NOW,
    )
  })

  it("asks Stripe rather than believing the event", async () => {
    /*
     * The payload is authentic and may still be out of date: Stripe does not
     * promise order, and two updates arriving backwards would otherwise
     * leave the older one's capabilities in place for good. Here the event
     * says the merchant can charge and Stripe says they cannot.
     */
    answers({ ...CURRENT, charges_enabled: false })

    await handleAccountUpdated(
      event({ payload: { data: { object: { ...CURRENT, charges_enabled: true } } } }),
      { secretKey: KEY, now: NOW },
    )

    expect(syncAccount).toHaveBeenCalledWith(
      expect.objectContaining({ chargesEnabled: false }),
      NOW,
    )
  })

  it("asks about the account the event names", async () => {
    await handleAccountUpdated(event({ account: "acct_other" }), { secretKey: KEY, now: NOW })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]

    expect(url).toContain("acct_other")
    expect((init.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${KEY}`)
  })

  it("raises a refusal rather than swallowing it", async () => {
    // Stripe declining to describe an account we hold a connection for is
    // worth somebody looking at.
    answers({ error: { message: "No such account" } }, 404)

    await expect(handleAccountUpdated(event(), { secretKey: KEY, now: NOW })).rejects.toThrow(
      "No such account",
    )

    expect(syncAccount).not.toHaveBeenCalled()
  })

  it("refuses an event about no connected account", async () => {
    // The route rejects these before anything is recorded, so the only way
    // here is a caller that skipped the check.
    await expect(
      handleAccountUpdated(event({ account: null }), { secretKey: KEY, now: NOW }),
    ).rejects.toThrow("evt_1")

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
