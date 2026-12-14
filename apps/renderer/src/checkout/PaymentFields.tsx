"use client"

import type { CheckoutTheme } from "@checkout-studio/schema"
import type { PaymentSurfaceProps } from "@checkout-studio/plugin-checkout"
import type { Stripe, StripeElements, StripePaymentElement } from "@stripe/stripe-js"
import { useEffect, useRef, useState } from "react"
import type { ReactElement } from "react"

import { toStripeAppearance, type ColorScheme } from "./appearance"
import { confirmPayment } from "./confirm"
import { declineFor } from "./declines"
import { outcomeFor } from "./outcome"
import { deferStripe, type DeferStripeOptions, type StripeStatus } from "./defer-stripe"
import { startPayment } from "./start"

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
 * ## The payer is registered, not returned
 *
 * A Submit Button is somewhere else on the page — the merchant decides
 * where — so the checkout is the only thing it and these fields share. What
 * is registered closes over the mounted element and reads the basket from a
 * ref, because the press arrives long after this render.
 *
 * ## A customer coming back from their bank
 *
 * A redirect-based method returns somebody to a page that has just loaded.
 * Nothing was pressed and no payer ran, so the result is read from the url
 * and reported rather than returned: the intent is retrieved from Stripe,
 * because the status on the url is typed by whoever holds the browser.
 *
 * That visit is also the one that cannot afford the deferred load, so it
 * does not get one.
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
  /** Which page is being paid for. The server prices that page's document. */
  pageId: string
  /**
   * The session the quote was signed against, read when a payment starts
   * rather than passed as a value. The first quote is what issues one, and
   * these fields are built before it arrives.
   */
  sessionId: () => string | undefined
  /** Where a redirect-based payment method comes back to. */
  returnUrl: string
  /**
   * The payment this page was returned to, when it was.
   *
   * Read from the url by whoever renders the page rather than from
   * `window` in here, so that what the fields do with it can be tested
   * without a browser to stage a redirect in.
   *
   * Absent on nearly every visit.
   */
  returnedSecret?: string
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
  return function PaymentFields({
    quote,
    selections,
    register,
    report,
  }: PaymentSurfaceProps): ReactElement {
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

    /*
     * The quote and the basket, mirrored for the same reason the total is.
     * The payer runs when somebody presses a button that is somewhere else
     * on the page, long after this render, and has to send what the cart
     * says then.
     */
    const priced = useRef(quote)
    priced.current = quote
    const chosen = useRef(selections)
    chosen.current = selections

    useEffect(() => {
      return deferStripe(
        {
          publishableKey: config.publishableKey,
          account: config.account,
          ...(config.delayMs === undefined ? {} : { delayMs: config.delayMs }),
          ...(config.load === undefined ? {} : { load: config.load }),
          /*
           * A page somebody was sent back to needs Stripe at once. Waiting
           * three seconds to tell them whether they have been charged, or
           * waiting for them to touch a field they have no reason to
           * touch, is the whole deferral working against the one visit
           * that cannot afford it.
           */
          eager: config.returnedSecret !== undefined,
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

    useEffect(() => {
      const instance = stripe.current
      const secret = config.returnedSecret

      if (status !== "ready" || instance === null || secret === undefined) return

      /*
       * Asked once, and the status is what makes it once: the loader
       * reports `ready` a single time, so this effect's one dependency
       * changes to it once and never again. A flag beside that would be a
       * guard for a case the loader cannot produce — which is what
       * mutation testing said when removing it changed nothing.
       *
       * Strict mode's double mount happens while the status is still
       * `waiting`, so both of those runs return above.
       */
      void instance
        .retrievePaymentIntent(secret)
        .then((result) => {
          /*
           * Stripe's answer and nothing else. The url also carries a
           * status, and it is the one piece of a return that must not be
           * trusted — see `returned.ts`.
           */
          report(
            result.error === undefined
              ? outcomeFor(result.paymentIntent)
              : { outcome: "failed", decline: declineFor(result.error) },
          )
        })
        .catch(() => {
          /*
           * The request itself failed: the customer is back from their bank
           * on a connection that has since gone. Saying nothing would leave
           * somebody who may well have paid looking at a checkout that
           * behaves as though they had not.
           */
          report({
            outcome: "failed",
            decline: {
              message:
                "We could not check your payment. Please refresh, and contact us before paying again.",
              reason: "retrieve-failed",
            },
          })
        })
      // `report` is the provider's and does not change under a mounted
      // checkout; listing it would be listing a constant.
    }, [status])

    useEffect(() => {
      const instance = stripe.current
      const created = elements.current

      /*
       * Registered once the element is mounted and not before. A payer
       * offered earlier would be one a Submit Button could call with no
       * card field on the page to collect from.
       *
       * Keyed on the status for the same reason the effect above is: it is
       * what the loader reports, and the refs are only populated by the
       * effect that runs on it.
       */
      if (status !== "ready" || instance === null || created === null) return undefined

      return register(() =>
        confirmPayment({
          stripe: instance,
          elements: created,
          returnUrl: config.returnUrl,
          start: () =>
            startPayment({
              pageId: config.pageId,
              sessionId: config.sessionId(),
              quote: priced.current,
              selections: chosen.current,
            }),
        }),
      )
      // `register` is the provider's and does not change under a mounted
      // checkout; listing it would be listing a constant.
    }, [status])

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
