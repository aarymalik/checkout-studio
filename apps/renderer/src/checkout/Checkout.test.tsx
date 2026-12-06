import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const built = vi.hoisted(() => vi.fn())

vi.mock("./source", () => ({
  checkoutSource: (pageId: string) => {
    built(pageId)

    return { quote: vi.fn() }
  },
}))

const { Checkout } = await import("./Checkout")

/**
 * The wrapper that puts a published page inside a checkout.
 *
 * There is almost nothing in it, and the one thing there is matters: the
 * source holds the session, so it has to be built once and not again. The
 * rest of what this component does — that the tree inside it stays on the
 * server — is not a thing a unit test can see, and the renderer's own
 * end-to-end suite asserts it by checking a static page still ships no
 * JavaScript.
 */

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
    built.mockClear()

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
    built.mockClear()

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
