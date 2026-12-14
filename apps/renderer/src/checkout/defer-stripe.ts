import type { Stripe } from "@stripe/stripe-js"
import { loadStripe } from "@stripe/stripe-js"

/**
 * Stripe.js, fetched when the customer looks like they need it.
 *
 * docs/stripe-integration.md § Loading, and docs/phases.md Phase 13 step 10.
 * Stripe.js is a third-party script measured in hundreds of kilobytes. A
 * checkout that fetches it during the first paint spends its LCP budget on a
 * script the customer may never reach.
 *
 * ## Two triggers, whichever comes first
 *
 * Unless the caller already knows it needs Stripe — see `eager`.
 *
 * The first focus on a form field, because somebody filling one in is about
 * to pay. And three seconds after the largest paint, because somebody
 * reading the page is also about to pay — waiting for them to touch
 * something would make the element arrive late for the customer who scrolls,
 * decides and clicks.
 *
 * ## There is always a trigger
 *
 * Where the paint cannot be observed — an older browser, an entry type the
 * runtime does not know — the delay runs from the call instead. A Payment
 * Element that never loads because a performance API was missing would be
 * the most expensive possible way to save a request, and error-handling.md
 * is explicit that this component never degrades quietly.
 *
 * ## No React in here
 *
 * The triggers are a document listener and a timer, and the states are a
 * four-value machine. None of that is a rendering concern, and keeping it
 * out of a hook is what lets it be tested by driving a real document and a
 * real clock rather than a component harness.
 */

export type StripeStatus = "waiting" | "loading" | "ready" | "failed"

export interface StripeState {
  /** Null unless the status is `ready`. */
  stripe: Stripe | null
  status: StripeStatus
}

export interface DeferStripeOptions {
  publishableKey: string
  /** The merchant's connected account. Charges are created on it directly. */
  account?: string
  /** Injected in tests. The real one injects Stripe's script tag. */
  load?: typeof loadStripe
  /** Injected in tests, where waiting three seconds takes three seconds. */
  delayMs?: number
  /**
   * Loads at once, without waiting for either trigger.
   *
   * For a page that already knows it needs Stripe: a customer coming back
   * from their bank, whose payment cannot be read until Stripe.js is here.
   * Deferring for them would mean waiting three seconds to tell somebody
   * whether they have been charged, or waiting for them to touch a field
   * they have no reason to touch.
   */
  eager?: boolean
}

/** Long enough to be past the paint, short enough to beat a decisive reader. */
const DELAY_AFTER_PAINT_MS = 3_000

/** What counts as a form field for the purpose of "they are about to pay". */
const FIELDS = new Set(["INPUT", "SELECT", "TEXTAREA"])

/**
 * Watches for either trigger, loads once, and reports every state it passes
 * through. Returns the teardown.
 *
 * `onChange` is called with `loading` before the request starts rather than
 * after it finishes, because the skeleton in the element's reserved
 * dimensions is the thing that needs to know.
 */
export function deferStripe(
  options: DeferStripeOptions,
  onChange: (state: StripeState) => void,
): () => void {
  const {
    publishableKey,
    account,
    load = loadStripe,
    delayMs = DELAY_AFTER_PAINT_MS,
    eager = false,
  } = options

  let live = true
  /*
   * Not derived from the last reported status: both triggers can fire in the
   * same tick, and a status read back from the caller would still say
   * `waiting` for the second of them. Two loads would be two script tags.
   */
  let started = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let observer: PerformanceObserver | undefined

  function report(state: StripeState): void {
    if (live) onChange(state)
  }

  function begin(): void {
    if (started) return

    started = true
    report({ stripe: null, status: "loading" })

    load(publishableKey, account === undefined ? undefined : { stripeAccount: account })
      .then((stripe) => {
        /*
         * `loadStripe` resolves with null when the script was blocked — an
         * extension, a corporate proxy, an offline customer. A different
         * shape from a rejection and the same meaning here: there is no
         * Stripe, and the element has to say so.
         */
        report(stripe === null ? { stripe: null, status: "failed" } : { stripe, status: "ready" })
      })
      .catch(() => {
        report({ stripe: null, status: "failed" })
      })
  }

  function onFocusIn(event: FocusEvent): void {
    const target = event.target

    if (target instanceof HTMLElement && FIELDS.has(target.tagName)) begin()
  }

  function restartTimer(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(begin, delayMs)
  }

  if (eager) {
    /*
     * No listener, no observer, no timer. There is nothing left to wait
     * for, and installing triggers for a load that has already started
     * would be three teardowns for an event that cannot matter.
     */
    begin()

    return () => {
      live = false
    }
  }

  document.addEventListener("focusin", onFocusIn)

  try {
    observer = new PerformanceObserver(restartTimer)
    /*
     * Buffered, because the largest paint has very often already happened by
     * the time anything calls this. Without it the common case is no entry
     * at all, and the only trigger left would be the floor below.
     */
    observer.observe({ type: "largest-contentful-paint", buffered: true })
  } catch {
    observer = undefined
  }

  /*
   * The floor. Started here as well as from each paint, so a page whose
   * largest paint never reports still loads — the delay simply runs from
   * earlier, which is the safe direction to be wrong in.
   */
  restartTimer()

  return () => {
    live = false
    document.removeEventListener("focusin", onFocusIn)
    if (timer !== undefined) clearTimeout(timer)
    observer?.disconnect()
  }
}
