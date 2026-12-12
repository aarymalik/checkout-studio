import type { CheckoutDataSource } from "@checkout-studio/plugin-checkout"
import type { Quote, QuoteProblem, QuoteResult, Selections } from "@checkout-studio/types"

/**
 * The data source a published checkout actually uses.
 *
 * Phase 11 built the components against an interface and said the real one
 * would arrive with the pricing engine. This is it — the implementation of
 * `CheckoutDataSource` that talks to `POST /api/checkout/quote`.
 *
 * It lives in the application rather than the plugin for the reason the
 * plugin's own entry point gives: "a data source is a property of the
 * application doing the rendering rather than of the plugin". The plugin
 * ships to anybody; this knows there is a server and where it is.
 *
 * ## It holds the session, and nothing else does
 *
 * The first quote arrives without one and the server issues one back. Every
 * later request carries it, which is what ties a sequence of quotes to one
 * customer at one page — and what the signature is bound to.
 *
 * Held in a closure rather than in React state on purpose. A session id is
 * not something the page displays or re-renders for, and state would make
 * every component that reads the checkout re-render the moment one arrived.
 *
 * It is kept even when a quote is refused. A refusal still carries the
 * session the server opened, and forgetting it would open a new one on the
 * next keystroke — a row per rejected coupon code.
 *
 * ## Aborting is the provider's business
 *
 * The signal comes straight from the provider, which cancels the request in
 * flight whenever the cart changes again. The rejection that causes is not
 * caught here: the provider checks `aborted` before it reacts to anything,
 * so an abort has to reach it as a rejection rather than as a problem that
 * would blank a total the customer is still looking at.
 */

const ENDPOINT = "/api/checkout/quote"

interface Answer {
  quote?: Quote
  problem?: QuoteProblem
  sessionId?: string
  error?: string
}

/** What a status means when the body did not say. */
function problemFor(status: number, message: string | undefined): QuoteProblem {
  if (status === 404) {
    return {
      code: "unavailable",
      message: message ?? "This checkout is no longer available.",
    }
  }

  /*
   * Everything else, including being asked to slow down. The contract's codes
   * are a closed set and none of them means "too quickly" — `unknown` with
   * the server's own words is more use to a customer than `unavailable`,
   * which would say the checkout has gone when it has not.
   */
  return { code: "unknown", message: message ?? "We could not work out your total just now." }
}

/**
 * The source, plus the one thing about it the payment needs.
 *
 * `CheckoutDataSource` is the plugin's seam and says nothing about
 * sessions, which is right — a component rendering a total has no business
 * with one. Taking a payment does: the intent is created against the
 * session the quote was signed for, and the server will not accept a quote
 * presented for any other.
 *
 * So the session is readable here rather than added to the seam. The
 * application wires both into the page; the plugin stays unaware that a
 * session exists at all.
 */
export interface CheckoutSource extends CheckoutDataSource {
  /** The session the server issued, or undefined before the first quote. */
  sessionId: () => string | undefined
}

export function checkoutSource(pageId: string): CheckoutSource {
  let sessionId: string | undefined

  return {
    sessionId: () => sessionId,

    async quote(selections: Selections, signal?: AbortSignal): Promise<QuoteResult> {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pageId,
          // Omitted from the JSON when there is none, which is what the
          // first request of a checkout looks like.
          sessionId,
          selections,
        }),
        ...(signal === undefined ? {} : { signal }),
      })

      /*
       * A body that is not JSON is a proxy or a gateway answering instead of
       * us. There is nothing in it worth showing, and the customer gets the
       * same words as any other failure.
       */
      const answer = await (response.json() as Promise<Answer>).catch((): Answer => ({}))

      if (answer.sessionId !== undefined) sessionId = answer.sessionId

      if (response.ok && answer.quote !== undefined) {
        return { ok: true, quote: answer.quote }
      }

      /*
       * The server's own problem when it sent one, because it says more than
       * a status does — which coupon was refused, and why.
       */
      if (answer.problem !== undefined) return { ok: false, problem: answer.problem }

      return { ok: false, problem: problemFor(response.status, answer.error) }
    },
  }
}
