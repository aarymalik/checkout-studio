import type { StyleProperties } from "@checkout-studio/schema"

/**
 * What the button that takes the money looks like.
 *
 * Full width and the theme's primary colour, because it is the one thing on
 * a checkout page a customer is meant to press. Every value is the theme's,
 * so it agrees with the page rather than with whatever this plugin thought
 * a button looks like.
 */
export const PAY_BUTTON_STYLES: Readonly<Record<string, StyleProperties>> = {
  button: {
    display: "block",
    width: "100%",
    paddingTop: "{spacing.3}",
    paddingBottom: "{spacing.3}",
    paddingLeft: "{spacing.4}",
    paddingRight: "{spacing.4}",
    fontSize: "{typography.scale.body.fontSize}",
    fontWeight: "{typography.scale.h4.fontWeight}",
    color: "{colors.primaryForeground}",
    backgroundColor: "{colors.primary}",
    borderWidth: "0",
    borderRadius: "{radius.md}",
    cursor: "pointer",
  },

  /*
   * Nothing to pay with. A background colour of our own means the browser's
   * own disabled rendering never applies, so without a rule here the button
   * looks exactly as pressable as a working one — which the gallery
   * screenshot is what showed.
   *
   * The theme's muted pair rather than an opacity. Dimming the whole button
   * dims the label with it, and a disabled control is still a control
   * somebody has to be able to read. It also keeps this state visibly
   * different from paying, which is the dimmed primary below — the two are
   * unpressable for different reasons and a customer should not have to
   * work out which.
   */
  "button:disabled": {
    backgroundColor: "{colors.surface-subtle}",
    color: "{colors.foreground-muted}",
    cursor: "not-allowed",
  },

  /*
   * Paying. Dimmed and showing a wait cursor, and still exactly where it
   * was — a button that moved or resized mid-payment would be a button
   * somebody's finger missed on the way down.
   */
  ".ck-pay-waiting": { opacity: "0.7", cursor: "wait" },

  ".ck-pay-message": {
    marginTop: "{spacing.2}",
    fontSize: "{typography.scale.small.fontSize}",
    color: "{colors.foreground-muted}",
  },

  /*
   * A payment that did not happen, said in more than colour. A customer who
   * cannot tell two shades of text apart still has to learn their card was
   * refused, so the words carry it and this only makes them easier to find.
   */
  ".ck-pay-failed": {
    marginTop: "{spacing.2}",
    fontSize: "{typography.scale.small.fontSize}",
    fontWeight: "{typography.scale.h4.fontWeight}",
    color: "{colors.danger}",
  },
}
