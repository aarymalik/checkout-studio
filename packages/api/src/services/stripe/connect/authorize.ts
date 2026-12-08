/**
 * Where a merchant goes to say yes.
 *
 * docs/stripe-integration.md gives the URL:
 *
 * ```
 * https://connect.stripe.com/oauth/authorize
 *   ?response_type=code
 *   &client_id=ca_…
 *   &scope=read_write
 *   &state=<token>
 * ```
 *
 * ## Connect Standard, and what `read_write` means here
 *
 * The scope reads alarmingly and is the ordinary one for Standard. It lets
 * the platform act on the connected account through the API — creating the
 * payment intents that are the whole point — while the merchant keeps their
 * own account, their own dashboard and their own support relationship. We
 * never hold a key for them, and `read_only` could not take a payment.
 *
 * ## The redirect is named rather than left to Stripe
 *
 * Stripe will use the default redirect configured on the platform when none
 * is given, which is one environment's URL and there is more than one. Naming
 * it means a merchant authorizing against a staging platform comes back to
 * staging. Stripe still only accepts a URI already registered, so this can
 * name a wrong one but not an attacker's.
 */

const AUTHORIZE_URL = "https://connect.stripe.com/oauth/authorize"

/** Standard's scope. `read_only` cannot create a charge. */
const SCOPE = "read_write"

export interface AuthorizeOptions {
  /** The platform's `ca_…`, not a secret and not a key. */
  clientId: string
  /** A single-use token from `issueState`. */
  state: string
  /** Where Stripe sends the merchant back, which it must already know. */
  redirectUri: string
}

export function authorizeUrl(options: AuthorizeOptions): string {
  const url = new URL(AUTHORIZE_URL)

  /*
   * Through URLSearchParams rather than built by hand. A state token is
   * base64url and a redirect carries a path and a query of its own, and
   * either pasted into a string unescaped is a URL that means something
   * else.
   */
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: options.clientId,
    scope: SCOPE,
    state: options.state,
    redirect_uri: options.redirectUri,
  }).toString()

  return url.toString()
}

/** Where Stripe sends a merchant back to, for a given application origin. */
export function connectRedirectUri(appUrl: string): string {
  return new URL("/api/stripe/connect/callback", appUrl).toString()
}
