"use client"

import { CheckoutProvider } from "@checkout-studio/plugin-checkout/renderer"
import { useState } from "react"
import type { ReactElement, ReactNode } from "react"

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
export function Checkout({
  pageId,
  children,
}: {
  pageId: string
  children: ReactNode
}): ReactElement {
  const [source] = useState(() => checkoutSource(pageId))

  return <CheckoutProvider source={source}>{children}</CheckoutProvider>
}
