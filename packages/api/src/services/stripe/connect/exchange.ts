import { stripeCall, type StripeOutcome } from "../client"

/**
 * Turning the code Stripe sends back into an account we can charge on.
 *
 * Two requests. The first trades the authorization code for the connected
 * account's id; the second asks what that account can actually do, because
 * an account that has authorized is not the same as an account that can take
 * a payment.
 *
 * ## The tokens are thrown away, deliberately
 *
 * The exchange answers with `access_token` and `refresh_token` as well as
 * `stripe_user_id`. Nothing here keeps them and nothing stores them.
 *
 * docs/stripe-integration.md chose Connect Standard with direct charges
 * precisely so that we never custody a merchant's credentials — "we would
 * custody credentials for thousands of merchants; one breach ends the
 * company". With direct charges the platform's own key plus a
 * `Stripe-Account` header is the whole of what is needed, so the tokens are
 * not merely unnecessary, they are a liability we declined.
 *
 * What is kept is the account id, which is not a secret. It appears in
 * Stripe's dashboard and in webhook payloads, and holding one grants
 * nothing.
 */

const TOKEN_URL = "https://connect.stripe.com/oauth/token"
const ACCOUNT_URL = "https://api.stripe.com/v1/accounts"

interface TokenResponse {
  stripe_user_id?: unknown
}

interface AccountResponse {
  charges_enabled?: unknown
  payouts_enabled?: unknown
  details_submitted?: unknown
  default_currency?: unknown
  country?: unknown
  capabilities?: unknown
  requirements?: unknown
}

/** What a connected account can do, as the database records it. */
export interface ConnectedAccount {
  stripeAccountId: string
  chargesEnabled: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  defaultCurrency: string | null
  country: string | null
  capabilities: Record<string, unknown>
  requirements: Record<string, unknown>
}

function flag(value: unknown): boolean {
  return value === true
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * Trades an authorization code for the account id it stands for.
 *
 * The code is single use at Stripe's end as well as ours, so a second
 * attempt with the same one is refused there — which is a 4xx and comes back
 * as a refusal rather than an exception.
 */
export async function exchangeCode(
  code: string,
  secretKey: string,
): Promise<StripeOutcome<string>> {
  const result = await stripeCall<TokenResponse>("stripe.connect.exchange", {
    url: TOKEN_URL,
    secretKey,
    form: { grant_type: "authorization_code", code },
  })

  if (!result.ok) return result

  const accountId = text(result.value.stripe_user_id)

  /*
   * A 200 without an account id is Stripe answering something we do not
   * understand. Treated as a refusal rather than stored as an empty string,
   * which would be a connection pointing at no account.
   */
  if (accountId === null) {
    return {
      ok: false,
      status: 502,
      code: null,
      message: "Stripe did not say which account was connected.",
    }
  }

  return { ok: true, value: accountId }
}

/**
 * Asks what the account can do.
 *
 * Separate from the exchange because it is asked again later — a merchant
 * who finishes onboarding after connecting changes none of this at our end
 * until somebody looks, which is what `account.updated` and the health check
 * are for.
 *
 * Every field is read defensively. These come from another company's API and
 * a missing `charges_enabled` must read as "cannot charge" rather than as
 * `undefined`, which is falsy today and a bug the first time something tests
 * it with `!==  false`.
 */
export async function fetchAccount(
  accountId: string,
  secretKey: string,
): Promise<StripeOutcome<ConnectedAccount>> {
  const result = await stripeCall<AccountResponse>("stripe.connect.account", {
    url: `${ACCOUNT_URL}/${encodeURIComponent(accountId)}`,
    method: "GET",
    secretKey,
  })

  if (!result.ok) return result

  return {
    ok: true,
    value: {
      stripeAccountId: accountId,
      chargesEnabled: flag(result.value.charges_enabled),
      payoutsEnabled: flag(result.value.payouts_enabled),
      detailsSubmitted: flag(result.value.details_submitted),
      defaultCurrency: text(result.value.default_currency),
      country: text(result.value.country),
      capabilities: record(result.value.capabilities),
      requirements: record(result.value.requirements),
    },
  }
}
