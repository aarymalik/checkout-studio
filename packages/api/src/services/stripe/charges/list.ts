import { stripeCall, type StripeOutcome } from "../client"

/**
 * Every charge Stripe took on one account during one window.
 *
 * The Stripe half of docs/stripe-integration.md § Reconciliation: "List
 * Stripe charges (succeeded) for the period". The other half is our own
 * orders, and the comparison between them is what catches the case where
 * prevention failed.
 *
 * ## The first paginated read in this codebase
 *
 * Everything before it retrieves one object by id. A list is different in
 * two ways that matter: it arrives in pages, and it can be arbitrarily long.
 * Both are handled here rather than by the caller, because a caller that
 * forgot either would quietly compare part of an account's charges against
 * all of its orders — and that does not fail, it reports phantom orders.
 *
 * ## A truncated listing must never be compared
 *
 * This is the whole reason `truncated` exists and is not an optimisation
 * detail. The comparison asks "is there an order for this charge" and "is
 * there a charge for this order". If some of the account's charges were not
 * read, every order behind them looks like an order with no charge — a
 * phantom order, which the spec sends to on-call as a critical alert. A
 * partial read does not produce a smaller answer; it produces a wrong one,
 * loudly, about the merchants who are busiest.
 *
 * So the flag is the listing's own word that it is not usable for
 * comparison, and the caller's business is to record the run as failed
 * rather than to compare what it got.
 *
 * ## Succeeded is filtered here, because Stripe cannot filter it
 *
 * `/v1/charges` takes `created`, `customer`, `payment_intent` and
 * `transfer_group`, and no status. So every charge in the window is read and
 * the failed and pending ones are dropped on this side. That is worth
 * saying out loud: the page budget below is spent on all of an account's
 * charges, not on the ones that will be compared, and an account with a bad
 * card problem spends it faster than its order count suggests.
 *
 * ## On the merchant's account
 *
 * Direct charges live there. Asked without the header, Stripe lists the
 * platform's own charges and cheerfully says the window was empty, which
 * would read as "this merchant took no money" — an answer that is wrong in
 * the most dangerous direction available.
 */

const CHARGES_URL = "https://api.stripe.com/v1/charges"

/** Stripe's maximum. Fewer would only mean more round trips for the same data. */
const PAGE_SIZE = 100

/**
 * How many pages one window will read before giving up on it.
 *
 * Five thousand charges in an hour, which is about one and a half a second
 * sustained, and roughly ten seconds of round trips at the far end of it.
 * An account past that needs its window cut into smaller ones, which is a
 * decision for whoever is reconciling rather than something to do silently
 * here — and until something does, saying so is strictly better than
 * comparing part of the picture.
 */
const PAGE_LIMIT = 50

/** The period to reconcile, half-open: `start` is included, `end` is not. */
export interface ChargeWindow {
  start: Date
  end: Date
}

export interface ListedCharge {
  id: string
  /**
   * The payment this charge settled, or null.
   *
   * What an order is keyed on, and so the whole of the join. Null is a real
   * answer rather than a fault: a charge created without an intent is one of
   * the merchant's own, taken some other way on an account that is theirs to
   * use, and there is no order of ours to look for.
   */
  paymentIntentId: string | null
  /** What was charged, in minor units. */
  amount: number
  /** Everything refunded against it so far, in minor units. */
  amountRefunded: number
  /** Lower case, as Stripe writes it. */
  currency: string
  /** When Stripe created it. */
  createdAt: Date
}

export interface ChargeListing {
  /** Only the succeeded ones, oldest first. */
  charges: ListedCharge[]
  /**
   * True when the account had more charges in the window than we read.
   *
   * Not a hint. A listing with this set describes part of an account, and
   * comparing part of an account reports phantom orders for charges that
   * exist. The caller records a failed run; it does not compare.
   */
  truncated: boolean
}

interface ChargeRow {
  id?: unknown
  payment_intent?: unknown
  amount?: unknown
  amount_refunded?: unknown
  currency?: unknown
  created?: unknown
  status?: unknown
}

interface ListResponse {
  data?: unknown
  has_more?: unknown
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

function minorUnits(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** Stripe's seconds. Null for anything that is not a usable instant. */
function instant(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null

  return new Date(value * 1_000)
}

/**
 * One row, or null if it is not a succeeded charge we can read.
 *
 * A charge Stripe did not describe fully is refused by the caller rather
 * than filled in, exactly as in `retrieve.ts`: these figures are compared
 * against money we have recorded, and a zero standing for "Stripe did not
 * say" would read as a charge that took nothing.
 */
function readCharge(row: ChargeRow): ListedCharge | null | "unreadable" {
  // Not an error. The window is read whole because Stripe will not filter by
  // status, so most accounts hand back some of these every hour.
  if (row.status !== "succeeded") return null

  const id = text(row.id)
  const currency = text(row.currency)
  const amount = minorUnits(row.amount)
  const amountRefunded = minorUnits(row.amount_refunded)
  const createdAt = instant(row.created)

  if (
    id === null ||
    currency === null ||
    amount === null ||
    amountRefunded === null ||
    createdAt === null
  ) {
    return "unreadable"
  }

  return {
    id,
    paymentIntentId: text(row.payment_intent),
    amount,
    amountRefunded,
    currency,
    createdAt,
  }
}

function pageUrl(window: ChargeWindow, after: string | null): string {
  const query = new URLSearchParams({
    "created[gte]": String(Math.floor(window.start.getTime() / 1_000)),
    "created[lt]": String(Math.floor(window.end.getTime() / 1_000)),
    limit: String(PAGE_SIZE),
  })

  if (after !== null) query.set("starting_after", after)

  return `${CHARGES_URL}?${query.toString()}`
}

export async function listCharges(
  window: ChargeWindow,
  account: string,
  secretKey: string,
): Promise<StripeOutcome<ChargeListing>> {
  const charges: ListedCharge[] = []
  let after: string | null = null

  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    const result: StripeOutcome<ListResponse> = await stripeCall<ListResponse>(
      "stripe.charge.list",
      { url: pageUrl(window, after), method: "GET", secretKey, account },
    )

    if (!result.ok) return result

    const rows = result.value.data

    /*
     * A 200 that is not a list. Refused rather than read as an empty window,
     * because an empty window is the answer that says this merchant took no
     * money — wrong in the most dangerous direction there is.
     */
    if (!Array.isArray(rows)) {
      return { ok: false, status: 502, code: null, message: "Stripe did not send a list." }
    }

    for (const row of rows as ChargeRow[]) {
      const charge = readCharge(row)

      if (charge === "unreadable") {
        return { ok: false, status: 502, code: null, message: "Stripe did not describe a charge." }
      }

      if (charge !== null) charges.push(charge)
    }

    if (result.value.has_more !== true) {
      // Stripe lists newest first, and the comparison reads better oldest
      // first. Reversed once here rather than sorted by whoever asks.
      charges.reverse()

      return { ok: true, value: { charges, truncated: false } }
    }

    /*
     * The cursor is the last row of the page as Stripe sent it, which is why
     * the reverse happens at the end rather than per page. An empty page
     * with `has_more` set would leave it unchanged and loop, so that ends
     * the walk as well.
     */
    const last = rows.at(-1)
    const cursor = text((last as ChargeRow | undefined)?.id)

    if (cursor === null) {
      charges.reverse()

      return { ok: true, value: { charges, truncated: false } }
    }

    after = cursor
  }

  /*
   * Out of pages with Stripe still saying there is more. What comes back is
   * part of an account, and the flag is what stops it being compared.
   */
  charges.reverse()

  return { ok: true, value: { charges, truncated: true } }
}
