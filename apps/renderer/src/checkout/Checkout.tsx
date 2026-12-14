"use client"

import { CheckoutProvider } from "@checkout-studio/plugin-checkout/renderer"
import type { CheckoutTheme } from "@checkout-studio/schema"
import { useState } from "react"
import type { ReactElement, ReactNode } from "react"

import type { ColorScheme } from "./appearance"
import { paymentFields } from "./PaymentFields"
import { returnedSecret } from "./returned"
import { checkoutSource } from "./source"

/**
 * The checkout a published page is inside.
 *
 * ## Why a component of our own, rather than the provider directly
 *
 * The provider takes a data source, and a data source is an object with a
 * method. A server component cannot hand one to a client component — only
 * data crosses that boundary, and a function is not data. So the page passes
 * a page id, which is a string, and the source is built here, on the client,
 * where it can be.
 *
 * The rendered tree arrives as `children`. That is the part worth knowing:
 * children pass through a client component without becoming client
 * components themselves, so the walker still runs on the server and a static
 * component still ships no JavaScript. Wrapping the tree costs the provider
 * and nothing else.
 *
 * ## Built once, and `useState` rather than `useMemo`
 *
 * The source holds the checkout session, so one rebuilt on a later render
 * would lose it — a new session row per render, and a signature bound to a
 * session the next request has already forgotten.
 *
 * `useMemo` reads as the obvious way to hold it and is the wrong one. React
 * is explicit that a memo is a performance hint it may throw away and
 * recompute, which for a cached value is nothing and for the only copy of a
 * session is the bug above, appearing rarely and under memory pressure.
 * `useState` with a lazy initialiser is the one that promises to call the
 * function once.
 *
 * A page id does not change under a mounted page — a different page is a
 * different route — so there is nothing for it to be keyed on.
 *
 * ## Every page gets one
 *
 * Including pages that sell nothing. Two things make that the simpler and
 * not the lazier choice. The checkout plugin is activated in the registry
 * for every page already, so its code is in the bundle whether this mounts
 * or not — scanning the document for a `checkout.` node would save no bytes.
 * And a provider with an empty cart does nothing at all: it returns before
 * it asks for a quote, because a Product Card puts its own product in the
 * cart from an effect and a page without one never fills it.
 */
/**
 * Which of the theme's two halves Stripe should be dressed in.
 *
 * `auto` is the page following the visitor, and only the visitor's browser
 * knows what that is. Resolved once on mount rather than watched: a Payment
 * Element that restyled itself mid-payment because somebody's laptop reached
 * sunset would be worse than one that is briefly the wrong shade.
 *
 * Read in a lazy initialiser, so the server never evaluates it. Nothing it
 * decides reaches the server-rendered markup — the fields mount after Stripe
 * loads, which is long after hydration — so there is nothing to mismatch.
 */
function schemeFor(colorMode: CheckoutPayment["colorMode"]): ColorScheme {
  if (colorMode === "dark") return "dark"
  if (colorMode === "light") return "light"

  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light"
}

export interface CheckoutPayment {
  /** The merchant's connected account. Absent when they cannot take money. */
  account: string
  publishableKey: string
  theme: CheckoutTheme
  colorMode: "auto" | "light" | "dark" | undefined
}

export function Checkout({
  pageId,
  payment,
  children,
}: {
  pageId: string
  /**
   * Absent when this page cannot take a payment, which the Payment Element
   * then says explicitly. A page with no Payment Element on it passes
   * nothing either, and nothing asks.
   */
  payment?: CheckoutPayment
  children: ReactNode
}): ReactElement {
  const [source] = useState(() => checkoutSource(pageId))

  /*
   * Built once, like the source, and for a stronger reason: the fields hold
   * a Stripe instance and a mounted element, so a new component identity on
   * a later render would unmount somebody's half-typed card.
   */
  const [surface] = useState(() =>
    payment === undefined
      ? undefined
      : paymentFields({
          publishableKey: payment.publishableKey,
          account: payment.account,
          theme: payment.theme,
          scheme: schemeFor(payment.colorMode),
          pageId,
          sessionId: source.sessionId,
          /*
           * Back to the page they were on. A redirect-based method leaves
           * the site to a bank and has to return somewhere, and the only
           * url this component can know is the one it is being rendered at.
           */
          returnUrl: typeof window === "undefined" ? "" : window.location.href,
          /*
           * Whether this page is one somebody was sent back to. Read here
           * rather than inside the fields so that what they do with it can
           * be tested without a browser to stage a redirect in.
           */
          ...(typeof window === "undefined"
            ? {}
            : (() => {
                const secret = returnedSecret(window.location.search)

                return secret === undefined ? {} : { returnedSecret: secret }
              })()),
        }),
  )

  return (
    <CheckoutProvider source={source} {...(surface === undefined ? {} : { payment: surface })}>
      {children}
    </CheckoutProvider>
  )
}
