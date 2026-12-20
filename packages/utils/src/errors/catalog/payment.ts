import { createError } from "../AppError"

/**
 * When money and our record of it disagree.
 *
 * docs/stripe-integration.md § Order Creation ends every one of its checks
 * the same way: "Any mismatch → PAYMENT_AMOUNT_MISMATCH, critical, halt,
 * alert." There is one code because there is one response — stop, and get a
 * person to look.
 */
export const paymentErrors = {
  /**
   * A payment that cannot become the order it was supposed to be.
   *
   * Both sides of the comparison are ours: what Stripe says was taken, and
   * the quote this server froze when it told Stripe what to charge. So this
   * is never a customer doing something wrong, and never worth retrying —
   * the same two records will disagree the same way for ever.
   *
   * `fatal` for that reason, and `critical` because somewhere a customer has
   * paid and has no order. error-handling.md puts that at the top of the
   * scale, and the reconciliation job exists for the cases where this was
   * missed rather than raised.
   */
  mismatch: (intentId: string, reason: string, detail: string) =>
    createError({
      code: "PAYMENT_AMOUNT_MISMATCH",
      domain: "payment",
      severity: "critical",
      recoverability: "fatal",
      message: `Payment ${intentId} cannot be recorded (${reason}): ${detail}`,
      userMessage: "Your payment went through, but we could not complete your order.",
      remediation: { label: "Contact support", action: "contact-support" },
      status: 500,
      context: { intentId, reason },
    }),
}
