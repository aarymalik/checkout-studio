import { minorUnitsPerMajor } from "@checkout-studio/utils"

/**
 * What a merchant is told when a customer's bank takes the money back.
 *
 * Kept apart from the sending, like the auth messages are, so the wording
 * can be read, reviewed and tested without a network in the way.
 *
 * ## It carries no link of ours
 *
 * § Disputes: "Merchant submits evidence via their own Stripe dashboard".
 * We are not the merchant of record and cannot file on their behalf, so the
 * one action this email asks for is one it cannot perform. Sending them to
 * a page of ours first would add a step to the most time-limited thing a
 * merchant ever has to do.
 *
 * ## The deadline is the point
 *
 * A chargeback is the one notification that is useless late, so the date
 * Stripe stops accepting evidence goes in the subject line where it cannot
 * be missed. Null when Stripe did not give one — an inquiry sometimes has
 * no deadline — and the subject then says what happened without promising a
 * date we do not have.
 */

export interface Composed {
  subject: string
  text: string
  html: string
}

export interface DisputeRaisedFacts {
  /** What the merchant called the project. Theirs, so it is escaped. */
  projectName: string
  /** What they called the checkout. Also theirs. */
  pageTitle: string
  orderId: string
  currency: string
  total: number
  amountRefunded: number
  /** Stripe's own word, underscored: `fraudulent`, `product_not_received`. */
  reason: string
  /** When Stripe stops accepting evidence, or null if it did not say. */
  evidenceDueBy: Date | null
  /** Null when they never gave one. */
  fullName: string | null
}

/**
 * Text going into HTML.
 *
 * The project name and the page title are the merchant's own words, and a
 * mail client that renders them as markup is a mail client rendering
 * whatever somebody typed into a page title. The auth messages interpolate
 * only URLs this codebase built, which is why they do not do this.
 */
function escaped(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/**
 * An amount a person can read.
 *
 * Degrades to the raw figure rather than throwing, which is the choice
 * `minorUnitsPerMajor` documents for a formatter: an ugly line in an email
 * is survivable and failing to send a chargeback notice is not.
 */
function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(
      amount / minorUnitsPerMajor(currency),
    )
  } catch {
    return `${String(amount)} ${currency}`
  }
}

/** A date a person can read, in UTC, because a server has no business guessing. */
function when(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date)
}

export function disputeRaisedEmail(facts: DisputeRaisedFacts): Composed {
  const amount = money(facts.total, facts.currency)
  const deadline = facts.evidenceDueBy === null ? null : when(facts.evidenceDueBy)

  const subject =
    deadline === null
      ? `A payment on ${facts.projectName} has been disputed`
      : `A payment on ${facts.projectName} has been disputed — respond by ${deadline}`

  const lines = [
    facts.fullName === null ? "Hello," : `Hello ${facts.fullName},`,
    "",
    `A customer's bank has disputed a payment taken through ${facts.pageTitle} on ${facts.projectName}.`,
    "",
    `Order: ${facts.orderId}`,
    `Amount: ${amount}`,
    `Reason given: ${facts.reason.replace(/_/g, " ")}`,
  ]

  if (facts.amountRefunded > 0) {
    lines.push(`Already refunded: ${money(facts.amountRefunded, facts.currency)}`)
  }

  lines.push(
    "",
    deadline === null
      ? "Respond from your Stripe dashboard. Stripe has not given a deadline for this one, so do not wait for us to send another."
      : `Respond from your Stripe dashboard by ${deadline}. A dispute nobody answers is decided for the customer.`,
    "",
    "We have kept everything the customer saw at the moment of purchase — the page exactly as it was published, what they filled in, and when — so you have it to hand when you write your response.",
  )

  const text = lines.join("\n")

  const html = [
    `<h1>${escaped(subject)}</h1>`,
    `<p>A customer's bank has disputed a payment taken through ${escaped(facts.pageTitle)} on ${escaped(facts.projectName)}.</p>`,
    "<ul>",
    `<li>Order: ${escaped(facts.orderId)}</li>`,
    `<li>Amount: ${escaped(amount)}</li>`,
    `<li>Reason given: ${escaped(facts.reason.replace(/_/g, " "))}</li>`,
    ...(facts.amountRefunded > 0
      ? [`<li>Already refunded: ${escaped(money(facts.amountRefunded, facts.currency))}</li>`]
      : []),
    "</ul>",
    `<p>${
      deadline === null
        ? "Respond from your Stripe dashboard. Stripe has not given a deadline for this one, so do not wait for us to send another."
        : `Respond from your Stripe dashboard by ${escaped(deadline)}. A dispute nobody answers is decided for the customer.`
    }</p>`,
    "<p>We have kept everything the customer saw at the moment of purchase — the page exactly as it was published, what they filled in, and when — so you have it to hand when you write your response.</p>",
  ].join("\n")

  return { subject, text, html }
}
