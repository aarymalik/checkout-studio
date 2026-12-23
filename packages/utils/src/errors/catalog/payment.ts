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

  /**
   * Stripe would not make a refund we asked for.
   *
   * Unlike the mismatch above, nothing is wrong with our records and no
   * money has moved. docs/stripe-integration.md § Refunds has the merchant
   * initiating this from their dashboard, so there is a person waiting for
   * a sentence.
   *
   * ## Whose fault it was decides everything else
   *
   * This is the one entry in the catalog that branches, because one upstream
   * status answers the only question that matters about a refusal. Stripe
   * saying 4xx means the request was wrong in a way the merchant can see —
   * "this charge has already been refunded", "this charge is disputed" — and
   * its own sentence is better than anything written here, because it is
   * about this order. Stripe saying 5xx, or answering something we cannot
   * read, is nobody's fault and worth trying again.
   *
   * A caller deriving that itself would be every caller deriving it, so it
   * lives with the error rather than beside it.
   */
  refundRefused: (upstreamStatus: number, detail: string) => {
    const ours = upstreamStatus >= 500

    return createError({
      code: "REFUND_REFUSED",
      domain: "payment",
      severity: ours ? "error" : "warning",
      recoverability: ours ? "retryable" : "user-retryable",
      message: `Stripe refused the refund with ${String(upstreamStatus)}: ${detail}`,
      userMessage: ours ? "Stripe could not be reached to make that refund." : detail,
      remediation: {
        label: ours ? "Retry" : "Contact support",
        action: ours ? "retry" : "contact-support",
      },
      status: ours ? 502 : 422,
      context: { upstreamStatus },
    })
  },
}
