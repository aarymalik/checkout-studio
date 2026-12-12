import "server-only"

import { stripeConnectionRepository } from "@checkout-studio/database"

import { getEnv } from "../env"
import type { CheckoutPayment } from "./Checkout"
import { takesPayment } from "./takesPayment"

import type { ResolvedPage } from "../published"

/**
 * What a page needs to take a payment, or nothing.
 *
 * Nothing is a real answer and the common one. A page with no Payment
 * Element never asks; a merchant who has not connected Stripe, or who
 * connected and stopped halfway through onboarding, has no account that can
 * charge — and in all three the Payment Element says so explicitly rather
 * than drawing an empty space.
 *
 * `chargesEnabled` rather than merely connected, for the reason the intent
 * route checks it: an account that has authorized is not an account that can
 * take money, and a customer discovering that at the moment they press pay
 * is a customer who has filled in a card for nothing.
 */
export async function paymentFor(page: ResolvedPage): Promise<CheckoutPayment | undefined> {
  if (!takesPayment(page.document)) return undefined

  const connection = await stripeConnectionRepository.findForCheckout(page.projectId)

  if (connection === null || !connection.chargesEnabled) return undefined

  return {
    account: connection.stripeAccountId,
    publishableKey: getEnv().NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    theme: page.theme,
    colorMode: page.document.settings.colorMode,
  }
}
