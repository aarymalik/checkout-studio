import type { CheckoutSchema, CheckoutTheme, Node } from "@checkout-studio/schema"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * What a page needs to take a payment, or nothing.
 *
 * Nothing is a real answer and the common one, and every path to it matters:
 * a page that is not a checkout, a merchant who never connected, and one who
 * connected and stopped halfway through onboarding all end with the Payment
 * Element saying so explicitly rather than drawing an empty space.
 */

const { findForCheckout } = vi.hoisted(() => ({ findForCheckout: vi.fn() }))

vi.mock("@checkout-studio/database", () => ({
  stripeConnectionRepository: { findForCheckout },
}))

vi.mock("../env", () => ({
  getEnv: () => ({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_123" }),
}))

const { paymentFor } = await import("./connection")

function nodeOf(id: string, type: string): Node {
  return {
    id,
    type,
    parentId: "root",
    children: [],
    props: {},
    styles: {},
    visibility: { hidden: false },
    animations: [],
    metadata: { locked: false },
  }
}

function pageOf(type: string, colorMode?: "auto" | "light" | "dark") {
  const document: CheckoutSchema = {
    version: "1.0.0",
    projectId: "proj_1",
    pageId: "page_1",
    theme: { themeId: "theme_1" },
    settings: colorMode === undefined ? {} : { colorMode },
    variables: {},
    root: "root",
    nodes: Object.fromEntries(
      [nodeOf("root", "core.page"), nodeOf("n1", type)].map((node) => [node.id, node]),
    ),
  }

  return {
    document,
    theme: { colors: {} } as unknown as CheckoutTheme,
    title: "Checkout",
    pageId: "page_1",
    projectId: "proj_1",
    revisionId: "rev_1",
    degraded: false,
    resolveAsset: () => null,
  }
}

const CONNECTED = { stripeAccountId: "acct_1", chargesEnabled: true }

beforeEach(() => {
  findForCheckout.mockReset()
  findForCheckout.mockResolvedValue(CONNECTED)
})

describe("a page that can take a payment", () => {
  it("names the merchant's account and the platform's key", async () => {
    const payment = await paymentFor(pageOf("checkout.payment-element"))

    expect(payment).toMatchObject({ account: "acct_1", publishableKey: "pk_test_123" })
  })

  it("carries the page's own colour mode, so Stripe is dressed to match", async () => {
    const payment = await paymentFor(pageOf("checkout.payment-element", "dark"))

    expect(payment?.colorMode).toBe("dark")
  })
})

describe("a page that cannot", () => {
  it("asks nothing at all when there is no payment element", async () => {
    /*
     * Most published pages are not checkouts. Every one of them would
     * otherwise pay for a query looking up an account it will never use.
     */
    const payment = await paymentFor(pageOf("marketing.testimonial"))

    expect(payment).toBeUndefined()
    expect(findForCheckout).not.toHaveBeenCalled()
  })

  it("is nothing when the merchant never connected", async () => {
    findForCheckout.mockResolvedValue(null)

    expect(await paymentFor(pageOf("checkout.payment-element"))).toBeUndefined()
  })

  it("is nothing when the merchant cannot charge yet", async () => {
    // Connected and stopped halfway through onboarding. A customer
    // discovering that at the moment they press pay has filled in a card
    // for nothing.
    findForCheckout.mockResolvedValue({ stripeAccountId: "acct_1", chargesEnabled: false })

    expect(await paymentFor(pageOf("checkout.payment-element"))).toBeUndefined()
  })

  it("looks the connection up for this page's own project", async () => {
    await paymentFor(pageOf("checkout.payment-element"))

    expect(findForCheckout).toHaveBeenCalledWith("proj_1")
  })
})
