import type { Stripe } from "@stripe/stripe-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { deferStripe } from "./defer-stripe"
import type { StripeState } from "./defer-stripe"

/**
 * When Stripe.js is fetched, and what the element is told while it waits.
 *
 * Driven against a real document and a real (faked) clock rather than a
 * component harness, which is what keeping the state machine out of a hook
 * buys. What these hold is the trade the whole file exists for: late enough
 * that the first paint does not pay for it, early enough that a customer
 * who has decided is not waiting on a script.
 */

const STRIPE = { id: "stripe" } as unknown as Stripe

/** Lets a test decide when the observer reports a paint, and whether it can. */
let observers: Array<() => void>
let observable: boolean

function stubObserver(): void {
  class Fake {
    constructor(private readonly callback: () => void) {}

    observe(): void {
      if (!observable) throw new TypeError("unsupported entry type")

      observers.push(this.callback)
    }

    disconnect(): void {
      observers = observers.filter((callback) => callback !== this.callback)
    }
  }

  vi.stubGlobal("PerformanceObserver", Fake)
}

function paint(): void {
  for (const callback of [...observers]) callback()
}

function field(tag: "input" | "select" | "textarea" | "div" = "input"): HTMLElement {
  const element = document.createElement(tag)

  // Focusable, so a div can be focused the way a custom control would be.
  if (tag === "div") element.tabIndex = 0
  document.body.append(element)

  return element
}

describe("deferStripe", () => {
  let load: ReturnType<typeof vi.fn>
  let states: StripeState[]
  let stop: (() => void) | undefined

  function start(options: Partial<Parameters<typeof deferStripe>[0]> = {}): void {
    stop = deferStripe(
      { publishableKey: "pk_test_1", load: load as never, delayMs: 3_000, ...options },
      (state) => states.push(state),
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()
    observers = []
    observable = true
    stubObserver()
    document.body.innerHTML = ""
    states = []
    load = vi.fn(async () => STRIPE)
  })

  afterEach(() => {
    stop?.()
    stop = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("fetches nothing when it starts", () => {
    start()

    /*
     * The whole point. A checkout that loads Stripe.js during the first
     * paint spends its LCP budget on a script the customer may never reach.
     */
    expect(load).not.toHaveBeenCalled()
    expect(states).toEqual([])
  })

  describe("the focus trigger", () => {
    it("fetches as soon as a field is focused", () => {
      start()

      field().focus()

      expect(load).toHaveBeenCalledTimes(1)
    })

    it("says it is loading before the request, not after", async () => {
      start()

      field().focus()

      // The skeleton in the element's reserved dimensions is what needs to
      // know, and it needs to know now rather than when the script lands.
      expect(states[0]).toEqual({ stripe: null, status: "loading" })
      await vi.runOnlyPendingTimersAsync()
    })

    it("ignores focus on something that is not a field", () => {
      start()

      field("div").focus()

      expect(load).not.toHaveBeenCalled()
    })

    it("counts a select and a textarea as fields", () => {
      start()
      field("select").focus()
      stop?.()

      states = []
      load.mockClear()
      start()
      field("textarea").focus()

      expect(load).toHaveBeenCalledTimes(1)
    })
  })

  describe("the paint trigger", () => {
    it("waits out the delay after the paint before fetching", () => {
      start()
      paint()

      vi.advanceTimersByTime(2_999)
      expect(load).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(load).toHaveBeenCalledTimes(1)
    })

    it("starts the delay again when a later paint is larger", () => {
      start()
      paint()

      vi.advanceTimersByTime(2_000)
      paint()
      vi.advanceTimersByTime(2_000)

      // Three seconds after the paint, not three after the first candidate.
      expect(load).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1_000)
      expect(load).toHaveBeenCalledTimes(1)
    })

    it("fetches anyway when the paint is never reported", () => {
      start()

      vi.advanceTimersByTime(3_000)

      // Nothing above the fold reports a largest paint. Without the floor
      // the element would wait for a focus that may never come.
      expect(load).toHaveBeenCalledTimes(1)
    })

    it("fetches anyway when the paint cannot be observed at all", () => {
      observable = false

      start()
      vi.advanceTimersByTime(3_000)

      /*
       * A Payment Element that never loads because a performance API was
       * missing would be the most expensive possible way to save a request.
       */
      expect(load).toHaveBeenCalledTimes(1)
    })
  })

  it("fetches once when both triggers fire", () => {
    start()

    field().focus()
    paint()
    vi.advanceTimersByTime(10_000)

    // Two loads would be two script tags.
    expect(load).toHaveBeenCalledTimes(1)
  })

  describe("what the element is told", () => {
    it("hands over Stripe when it arrives", async () => {
      start()
      field().focus()
      await vi.runOnlyPendingTimersAsync()

      expect(states.at(-1)).toEqual({ stripe: STRIPE, status: "ready" })
    })

    it("fails rather than waiting when the script is blocked", async () => {
      // `loadStripe` resolves with null for an extension or a proxy that
      // refused it — a different shape from a rejection, same meaning.
      load.mockResolvedValue(null)

      start()
      field().focus()
      await vi.runOnlyPendingTimersAsync()

      expect(states.at(-1)).toEqual({ stripe: null, status: "failed" })
    })

    it("fails when the request throws", async () => {
      load.mockRejectedValue(new Error("offline"))

      start()
      field().focus()
      await vi.runOnlyPendingTimersAsync()

      expect(states.at(-1)).toEqual({ stripe: null, status: "failed" })
    })

    it("never reports ready with no Stripe in hand", async () => {
      load.mockResolvedValue(null)

      start()
      field().focus()
      await vi.runOnlyPendingTimersAsync()

      /*
       * The one combination that would make an element mount against
       * nothing. Worth asserting over every state rather than the last.
       */
      expect(states.some((state) => state.status === "ready" && state.stripe === null)).toBe(false)
    })
  })

  describe("after it is stopped", () => {
    it("does not fetch on a focus that arrives later", () => {
      start()
      stop?.()
      stop = undefined

      field().focus()

      expect(load).not.toHaveBeenCalled()
    })

    it("does not fetch when the delay would have elapsed", () => {
      start()
      stop?.()
      stop = undefined

      vi.advanceTimersByTime(10_000)

      expect(load).not.toHaveBeenCalled()
    })

    it("says nothing about a request already in flight", async () => {
      start()
      field().focus()
      states = []

      stop?.()
      stop = undefined
      await vi.runOnlyPendingTimersAsync()

      // The caller is gone. Reporting into it is how a hook sets state on a
      // component nobody is rendering.
      expect(states).toEqual([])
    })

    it("lets go of the observer", () => {
      start()
      expect(observers).toHaveLength(1)

      stop?.()
      stop = undefined

      expect(observers).toHaveLength(0)
    })
  })

  describe("a caller that already knows it needs Stripe", () => {
    it("loads at once, without waiting for anything", () => {
      /*
       * A customer back from their bank. Waiting three seconds to tell them
       * whether they have been charged, or waiting for them to touch a
       * field they have no reason to touch, is the deferral working against
       * the one visit that cannot afford it.
       */
      start({ eager: true })

      expect(load).toHaveBeenCalledTimes(1)
    })

    it("watches for a paint it is not waiting for", () => {
      // Nothing left to observe, and an observer installed for a load
      // already underway is a teardown for an event that cannot matter.
      start({ eager: true })

      expect(observers).toHaveLength(0)
    })

    it("does not load a second time when a field is touched", () => {
      start({ eager: true })

      field().focus()

      expect(load).toHaveBeenCalledTimes(1)
    })

    it("does not load a second time when the delay runs out", () => {
      start({ eager: true })

      vi.advanceTimersByTime(10_000)

      expect(load).toHaveBeenCalledTimes(1)
    })

    it("stops reporting once it is let go", async () => {
      start({ eager: true })

      stop?.()
      stop = undefined
      await vi.runAllTimersAsync()

      expect(states.filter((state) => state.status === "ready")).toHaveLength(0)
    })
  })

  it("names the connected account the charge is created on", () => {
    start({ account: "acct_1" })

    field().focus()

    expect(load).toHaveBeenCalledWith("pk_test_1", { stripeAccount: "acct_1" })
  })

  it("asks for no account when the platform is the merchant", () => {
    start()

    field().focus()

    // Not `{ stripeAccount: undefined }`: Stripe reads the presence of the
    // option, and an explicit undefined is a different request.
    expect(load).toHaveBeenCalledWith("pk_test_1", undefined)
  })
})
