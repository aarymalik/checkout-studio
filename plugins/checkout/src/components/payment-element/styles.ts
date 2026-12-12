import type { StyleProperties } from "@checkout-studio/schema"

/**
 * What a payment area looks like before Stripe's own fields are inside it.
 *
 * Deliberately plain. Everything within the frame is drawn by Stripe to an
 * appearance built from the merchant's theme, so anything drawn here as
 * well would be a second opinion about the same box.
 *
 * The states that are ours are the two where there are no fields — waiting
 * and unavailable — and those are the ones with something to look at.
 */
export const PAYMENT_STYLES: Readonly<Record<string, StyleProperties>> = {
  ".ck-payment-label": {
    marginBottom: "{spacing.2}",
    fontSize: "{typography.scale.small.fontSize}",
    fontWeight: "{typography.scale.h4.fontWeight}",
    color: "{colors.foreground}",
  },

  ".ck-payment-waiting": {
    padding: "{spacing.4}",
    borderRadius: "{radius.md}",
    backgroundColor: "{colors.surfaceRaised}",
    color: "{colors.foregroundMuted}",
    fontSize: "{typography.scale.small.fontSize}",
  },

  /*
   * The unavailable state is bordered and coloured where the waiting one is
   * not. A customer who cannot pay should be able to tell at a glance that
   * this is not a thing that is about to finish loading.
   */
  ".ck-payment-unavailable": {
    padding: "{spacing.4}",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "{colors.danger}",
    borderRadius: "{radius.md}",
    /*
     * The page's own surface behind danger-coloured text and border. A
     * theme has one danger colour and no tinted pair to go with it, and
     * inventing a tint here would be this plugin deciding what a merchant's
     * red looks like at ten per cent.
     */
    backgroundColor: "{colors.surface}",
    color: "{colors.danger}",
    fontSize: "{typography.scale.small.fontSize}",
  },
}
