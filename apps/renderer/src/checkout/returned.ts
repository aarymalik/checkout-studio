/**
 * A customer coming back from their bank.
 *
 * A redirect-based payment method takes somebody away from the checkout and
 * Stripe sends them back to the return url with three parameters on it:
 * the intent, its client secret, and a status.
 *
 * ## The status in the url is ignored, deliberately
 *
 * It is the one piece of this that must not be trusted. A query string is
 * typed by whoever is holding the browser, so a page that read
 * `redirect_status=succeeded` and believed it would hand a free order to
 * anybody who could edit an address bar. Stripe's own documentation says to
 * retrieve the intent rather than read the parameter, and this is why.
 *
 * The secret is not a credential in the same sense: it only lets the holder
 * ask Stripe about one intent, and asking is exactly what we want to do.
 * Whatever Stripe answers is the truth about that payment, and a secret
 * somebody invented names no intent at all.
 *
 * ## Only on a page that was returned to
 *
 * Absent means an ordinary visit, which is nearly every visit. A checkout
 * that asked Stripe about a payment on every page load would be asking about
 * a payment nobody has made.
 */

const SECRET = "payment_intent_client_secret"

export function returnedSecret(search: string): string | undefined {
  /*
   * `URLSearchParams` takes the string with or without its leading `?`, and
   * answers null for a parameter that is not there. An empty one is not
   * there either: Stripe does not send the key without a value, so a page
   * carrying it is a page somebody has been editing.
   */
  const secret = new URLSearchParams(search).get(SECRET)

  return secret === null || secret === "" ? undefined : secret
}
