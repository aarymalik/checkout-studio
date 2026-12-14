import { useCheckout } from "@checkout-studio/plugin-checkout/renderer"
import { defaultTheme } from "@checkout-studio/schema"
import type { CheckoutTheme } from "@checkout-studio/schema"
import { cleanup, render, screen } from "@testing-library/react"
import type { ReactElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const built = vi.hoisted(() => vi.fn())
const fieldsBuilt = vi.hoisted(() => vi.fn())

/*
 * A session that does not exist yet. The first quote is what issues one, so
 * at the moment the page mounts there is none — which is the state a
 * configuration that read the value instead of keeping the function would
 * be stuck with for ever.
 */
let issued: string | undefined

vi.mock("./source", () => ({
  checkoutSource: (pageId: string) => {
    built(pageId)

    return { quote: vi.fn(), sessionId: () => (issued === undefined ? undefined : issued + pageId) }
  },
}))

vi.mock("./PaymentFields", () => ({
  paymentFields: (config: unknown) => {
    fieldsBuilt(config)

    return function Fields(): ReactElement {
      return <p>Stripe&apos;s fields</p>
    }
  },
}))

const { Checkout } = await import("./Checkout")
import type { CheckoutPayment } from "./Checkout"

/**
 * The wrapper that puts a published page inside a checkout.
 *
 * There is almost nothing in it, and the two things there are matter: the
 * source holds the session and the fields hold a mounted Stripe element, so
 * both have to be built once and not again. The rest of what this component
 * does — that the tree inside it stays on the server — is not a thing a unit
 * test can see, and the renderer's own end-to-end suite asserts it by
 * checking a static page still ships no JavaScript.
 */

/*
 * The real default rather than a hand-rolled partial: a theme missing a
 * branch tests the fixture.
 */
const THEME: CheckoutTheme = { ...defaultTheme }

/*
 * No default for the colour mode. `undefined` is one of its real values —
 * a document that never said — and a default parameter would quietly turn
 * the test for that case into a test for "light".
 */
function paymentOf(colorMode: CheckoutPayment["colorMode"]): CheckoutPayment {
  return { account: "acct_1", publishableKey: "pk_test_123", theme: THEME, colorMode }
}

/** Reads what the Payment Element would read, and says whether it found it. */
function Probe(): ReactElement {
  const checkout = useCheckout()
  const Surface = checkout?.payment

  return Surface === undefined ? <p>no fields</p> : <p>fields</p>
}

/** jsdom has no media queries, so the visitor's preference is stated here. */
function prefers(scheme: "dark" | "light"): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark") && scheme === "dark",
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  prefers("light")
  issued = undefined
})

afterEach(() => {
  /*
   * Explicit, because this app's Vitest setup does not register Testing
   * Library's automatic cleanup — without it every render stays in the
   * document and the second test finds two of everything.
   */
  cleanup()
  vi.unstubAllGlobals()
})

describe("the checkout wrapper", () => {
  it("renders the page inside it", () => {
    render(
      <Checkout pageId="page_1">
        <p>A checkout</p>
      </Checkout>,
    )

    expect(screen.getByText("A checkout")).toBeTruthy()
  })

  it("builds the source for the page it was given", () => {
    render(
      <Checkout pageId="page_7">
        <p>A checkout</p>
      </Checkout>,
    )

    expect(built).toHaveBeenCalledWith("page_7")
  })

  it("builds it once, however often the page re-renders", () => {
    /*
     * The session lives in that object. Rebuilding it on a later render
     * would open a new one, and a quote would be signed against a session
     * the next request had already forgotten.
     */
    const { rerender } = render(
      <Checkout pageId="page_1">
        <p>one</p>
      </Checkout>,
    )

    rerender(
      <Checkout pageId="page_1">
        <p>two</p>
      </Checkout>,
    )
    rerender(
      <Checkout pageId="page_1">
        <p>three</p>
      </Checkout>,
    )

    expect(screen.getByText("three")).toBeTruthy()
    expect(built).toHaveBeenCalledTimes(1)
  })
})

describe("a page that can take a payment", () => {
  it("hands the fields to whoever asks for them", () => {
    render(
      <Checkout pageId="page_1" payment={paymentOf("light")}>
        <Probe />
      </Checkout>,
    )

    expect(screen.getByText("fields")).toBeTruthy()
  })

  it("builds them against the merchant's account with the platform's key", () => {
    render(
      <Checkout pageId="page_1" payment={paymentOf("light")}>
        <Probe />
      </Checkout>,
    )

    expect(fieldsBuilt).toHaveBeenCalledWith(
      expect.objectContaining({
        account: "acct_1",
        publishableKey: "pk_test_123",
        theme: THEME,
      }),
    )
  })

  it("builds them once, however often the page re-renders", () => {
    /*
     * They hold a Stripe instance and a mounted element. A second identity
     * on a later render would unmount somebody's half-typed card.
     */
    const payment = paymentOf("light")

    const { rerender } = render(
      <Checkout pageId="page_1" payment={payment}>
        <p>one</p>
      </Checkout>,
    )

    rerender(
      <Checkout pageId="page_1" payment={payment}>
        <p>two</p>
      </Checkout>,
    )

    expect(screen.getByText("two")).toBeTruthy()
    expect(fieldsBuilt).toHaveBeenCalledTimes(1)
  })
})

describe("a page that cannot", () => {
  it("has no fields to hand over, which the Payment Element then says", () => {
    render(
      <Checkout pageId="page_1">
        <Probe />
      </Checkout>,
    )

    expect(screen.getByText("no fields")).toBeTruthy()
  })

  it("does not build any", () => {
    render(
      <Checkout pageId="page_1">
        <Probe />
      </Checkout>,
    )

    expect(fieldsBuilt).not.toHaveBeenCalled()
  })
})

describe("dressing Stripe to match the page", () => {
  function schemeOf(colorMode: CheckoutPayment["colorMode"]): unknown {
    render(
      <Checkout pageId="page_1" payment={paymentOf(colorMode)}>
        <Probe />
      </Checkout>,
    )

    return (fieldsBuilt.mock.calls[0]?.[0] as { scheme: unknown }).scheme
  }

  it("follows a page fixed to dark", () => {
    expect(schemeOf("dark")).toBe("dark")
  })

  it("follows a page fixed to light", () => {
    prefers("dark")

    expect(schemeOf("light")).toBe("light")
  })

  it("follows the visitor when the page follows the visitor", () => {
    prefers("dark")

    expect(schemeOf("auto")).toBe("dark")
  })

  it("is light where the visitor has asked for nothing", () => {
    expect(schemeOf("auto")).toBe("light")
  })

  it("follows the visitor when the page never said", () => {
    // A document saved before colour modes existed has no setting at all.
    prefers("dark")

    expect(schemeOf(undefined)).toBe("dark")
  })
})

describe("what the fields are told about the page", () => {
  function configOf(): Record<string, unknown> {
    render(
      <Checkout pageId="page_9" payment={paymentOf("light")}>
        <Probe />
      </Checkout>,
    )

    return fieldsBuilt.mock.calls[0]?.[0] as Record<string, unknown>
  }

  it("names the page being paid for", () => {
    expect(configOf()["pageId"]).toBe("page_9")
  })

  it("hands over the source's own session, read when it is needed", () => {
    /*
     * The function and not its value. The first quote is what issues a
     * session and the fields are built before it arrives, so a value taken
     * now would be undefined for the life of the page.
     */
    const read = configOf()["sessionId"] as () => string | undefined

    expect(read()).toBeUndefined()

    issued = "ses_"

    expect(read()).toBe("ses_page_9")
  })

  it("names the url a redirected payment comes back to", () => {
    // A bank takes the customer away and has to return them somewhere, and
    // the only url this component can know is the one it is rendered at.
    expect(configOf()["returnUrl"]).toBe(window.location.href)
  })
})

describe("a page somebody was sent back to", () => {
  function configOn(url: string): Record<string, unknown> {
    window.history.replaceState({}, "", url)
    render(
      <Checkout pageId="page_9" payment={paymentOf("light")}>
        <Probe />
      </Checkout>,
    )

    return fieldsBuilt.mock.calls[0]?.[0] as Record<string, unknown>
  }

  it("hands the fields the payment named on the url", () => {
    expect(configOn("/?payment_intent_client_secret=pi_1_secret")["returnedSecret"]).toBe(
      "pi_1_secret",
    )
  })

  it("hands them nothing on an ordinary visit", () => {
    // Nearly every visit, and the fields then ask Stripe about nothing.
    expect(configOn("/")["returnedSecret"]).toBeUndefined()
  })

  it("is not fooled by a status somebody typed", () => {
    /*
     * `redirect_status=succeeded` with no secret beside it is an address
     * bar, not a payment.
     */
    expect(configOn("/?redirect_status=succeeded")["returnedSecret"]).toBeUndefined()
  })
})
