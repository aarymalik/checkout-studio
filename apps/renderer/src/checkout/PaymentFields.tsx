"use client"

import type { CheckoutTheme } from "@checkout-studio/schema"
import type { PaymentSurfaceProps } from "@checkout-studio/plugin-checkout"
import type { Stripe, StripeElements, StripePaymentElement } from "@stripe/stripe-js"
import { useEffect, useRef, useState } from "react"
import type { ReactElement } from "react"

import { toStripeAppearance, type ColorScheme } from "./appearance"
import { deferStripe, type DeferStripeOptions, type StripeStatus } from "./defer-stripe"

/**
 * Stripe's own payment fields, inside the merchant's page.
 *
 * ## Mounted by hand rather than through Stripe's React bindings
 *
 * `@stripe/react-stripe-js` wants a promise of a Stripe instance to hand to
 * an `<Elements>` provider. `deferStripe` is not a promise — it is a state
 * machine that deliberately waits for the customer to look like they need
 * Stripe.js before fetching hundreds of kilobytes of it, which is the whole
 * of step 10. Wrapping it in a promise would either load eagerly and undo
 * that, or need an adapter between two shapes that disagree.
 *
 * One element, one mount, one unmount. The bindings would be a dependency on
 * the published checkout's critical path to save about twenty lines.
 *
 * ## The intent is created when somebody pays, not when the field appears
 *
 * Stripe's deferred mode takes an amount and a currency up front and the
 * intent at confirmation. That is the right way round here: an intent is
 * created for one amount, so creating it when the field mounts would leave a
 * stale one behind every time the customer changed their basket — and
 * changing a basket is what a checkout is for.
 *
 * It also puts the intent where the server already wants it. The quote is
 * recomputed at intent creation, which is a check worth making at the moment
 * of paying rather than minutes earlier.
 *
 * ## A changed total updates the element rather than replacing it
 *
 * `elements.update` keeps what the customer has typed. Tearing the element
 * down and building another would empty a half-filled card field because
 * somebody added a gift wrap.
 */

export interface PaymentFieldsConfig {
  publishableKey: string
  /** The merchant's connected account. Direct charges mount against it. */
  account: string
  theme: CheckoutTheme
  scheme: ColorScheme
  /** Injected in tests, where waiting three seconds takes three seconds. */
  delayMs?: number
  /** Injected in tests. The real one injects Stripe's script tag. */
  load?: DeferStripeOptions["load"]
}

/** What the customer is told while there is nothing to type into. */
const WORDS: Readonly<Record<Exclude<StripeStatus, "ready">, string>> = {
  waiting: "Payment options will appear here.",
  loading: "Loading payment options…",
  failed: "We could not load payment options. Please refresh and try again.",
}

export function paymentFields(
  config: PaymentFieldsConfig,
): (props: PaymentSurfaceProps) => ReactElement {
  return function PaymentFields({ quote }: PaymentSurfaceProps): ReactElement {
    const [status, setStatus] = useState<StripeStatus>("waiting")
    const stripe = useRef<Stripe | null>(null)
    const elements = useRef<StripeElements | null>(null)
    const element = useRef<StripePaymentElement | null>(null)
    const mount = useRef<HTMLDivElement | null>(null)

    /*
     * The total is held in a ref as well as read from props, because the
     * loader's callback fires outside this render and needs whatever the
     * basket says then rather than what it said when the effect ran.
     */
    const total = useRef(quote.total)
    total.current = quote.total

    useEffect(() => {
      return deferStripe(
        {
          publishableKey: config.publishableKey,
          account: config.account,
          ...(config.delayMs === undefined ? {} : { delayMs: config.delayMs }),
          ...(config.load === undefined ? {} : { load: config.load }),
        },
        (state) => {
          stripe.current = state.stripe
          setStatus(state.status)
        },
      )
      // Built once per mount. The configuration is fixed for the life of the
      // page, and re-running this would fetch Stripe.js again.
    }, [])

    useEffect(() => {
      const instance = stripe.current
      const node = mount.current

      /*
       * The status as well as the instance, though the loader only ever
       * hands over one when it is ready. The effect keys on the status, and
       * reading the thing it keys on says what it is waiting for — where
       * inferring readiness from a ref would be relying on another module's
       * invariant to be obvious.
       */
      if (status !== "ready" || instance === null || node === null) return undefined

      const created = instance.elements({
        mode: "payment",
        amount: total.current,
        currency: quote.currency.toLowerCase(),
        appearance: toStripeAppearance(config.theme, config.scheme),
      })

      const payment = created.create("payment")

      payment.mount(node)
      elements.current = created
      element.current = payment

      return () => {
        payment.destroy()
        elements.current = null
        element.current = null
      }
      // The currency cannot change under a mounted checkout — it is the
      // page's — so only becoming ready rebuilds this.
    }, [status])

    useEffect(() => {
      /*
       * A total that moved while the fields were already up. Updated rather
       * than remounted, so a half-typed card survives a gift wrap.
       */
      elements.current?.update({ amount: quote.total })
    }, [quote.total])

    if (status !== "ready") {
      return (
        <p className="ck-payment-waiting" role="status">
          {WORDS[status]}
        </p>
      )
    }

    return <div ref={mount} data-ck-payment-fields />
  }
}
