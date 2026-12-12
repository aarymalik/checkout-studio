import { defineProperties } from "@checkout-studio/plugin-sdk"

/**
 * What a merchant can write on the button that takes the money.
 *
 * Four strings and no more. There is no property for whether it is
 * pressable, because that is whether there is anything to pay with; none
 * for what a failure says, because the card and the server say that; and
 * none for where a paid checkout goes next, because a control that sent
 * somebody somewhere after a payment would be a redirect a browser decided.
 */
export const payButtonProperties = defineProperties([
  { key: "label", target: "prop", label: "Label", group: "General", control: "text" },
  {
    key: "payingLabel",
    target: "prop",
    label: "While paying",
    group: "General",
    control: "text",
    help: "Shown from the press until the payment is answered.",
  },
  {
    key: "paidMessage",
    target: "prop",
    label: "Paid message",
    group: "General",
    control: "text",
    help: "Shown once the money has been taken.",
  },
  {
    key: "pendingMessage",
    target: "prop",
    label: "Pending message",
    group: "Advanced",
    control: "text",
    help: "For methods that are accepted first and settle later, such as bank debits.",
  },
])
