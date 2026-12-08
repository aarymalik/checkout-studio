import { stripeConnectionRepository } from "@checkout-studio/database"

import { exchangeCode, fetchAccount } from "./exchange"
import { consumeState } from "./state"

/**
 * Finishing what the merchant started.
 *
 * The callback arrives at the browser, so everything that decides whether
 * to trust it happens here rather than in whatever page the merchant lands
 * on afterwards.
 *
 * ## The state is spent first, always
 *
 * Before the code is exchanged, before anything is written, and on every
 * path out of here including the ones that fail. A state left unspent after
 * a failed attempt is a state somebody can present again — and the second
 * attempt would arrive with a fresh code and no evidence that the first one
 * went wrong.
 *
 * It is also what says which project this is for. Nothing in Stripe's
 * callback names one, and a project id in the query would be a project id
 * the caller chose.
 *
 * ## Why the refusals are told apart here and not to the browser
 *
 * A caller needs to know whether to say "you cancelled", "that link has
 * expired" or "Stripe would not talk to us", because those are three
 * different things for a merchant to do next. The browser is told one of
 * those sentences and never which check produced it.
 */

export type ConnectRefusal =
  /** The state did not verify. Unknown, expired, spent, or tampered with. */
  | "state"
  /** The merchant said no at Stripe, or the callback carried no code. */
  | "no-code"
  /** Stripe refused to trade the code. A reused code is the usual reason. */
  | "exchange"
  /** The account could not be read, which a deauthorization looks like. */
  | "account"

export type ConnectResult =
  | { ok: true; projectId: string; chargesEnabled: boolean }
  | {
      ok: false
      reason: ConnectRefusal
      /**
       * Known on every refusal but `state`, because the state is what says
       * it — which is what lets the caller send the merchant back to the
       * project they were connecting rather than to a list of all of them.
       */
      projectId: string | null
      /** For the log. Stripe's words, which are about Stripe and not for a merchant. */
      detail: string | null
    }

export interface CompleteConnectInput {
  state: string
  /** Absent when the merchant denied the authorization. */
  code: string | null
}

export interface CompleteConnectOptions {
  stateSecret: string
  /** The platform's key. The exchange authenticates as us, never as them. */
  secretKey: string
  now: Date
}

export async function completeConnect(
  input: CompleteConnectInput,
  options: CompleteConnectOptions,
): Promise<ConnectResult> {
  const flow = await consumeState(input.state, options.stateSecret)

  if (flow === null) return { ok: false, reason: "state", projectId: null, detail: null }

  const code = input.code?.trim() ?? ""

  if (code === "") {
    return { ok: false, reason: "no-code", projectId: flow.projectId, detail: null }
  }

  const exchanged = await exchangeCode(code, options.secretKey)

  if (!exchanged.ok) {
    return {
      ok: false,
      reason: "exchange",
      projectId: flow.projectId,
      detail: exchanged.message,
    }
  }

  const account = await fetchAccount(exchanged.value, options.secretKey)

  /*
   * Nothing is stored when the account cannot be read. A row holding an id
   * and no capabilities would be a project that has connected and cannot
   * charge, with nothing to say whether that is the account's state or our
   * failure to ask.
   */
  if (!account.ok) {
    return { ok: false, reason: "account", projectId: flow.projectId, detail: account.message }
  }

  const stored = await stripeConnectionRepository.connect(
    { userId: flow.userId, projectId: flow.projectId },
    account.value,
    options.now,
  )

  return { ok: true, projectId: flow.projectId, chargesEnabled: stored.chargesEnabled }
}
