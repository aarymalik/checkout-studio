-- A session now keeps the quote its payment intent was created for.
--
-- The webhook that says a payment succeeded arrives minutes or days later
-- and carries no prices of ours. Without the quote there is nothing to
-- check the amount against and nothing to build the order's lines from, so
-- it is frozen here at the moment Stripe is told what to charge.
--
-- Nullable, because a session that never reached a payment never had one.
ALTER TABLE "CheckoutSession" ADD COLUMN "quote" JSONB;

-- One intent belongs to one session. The webhook finds the session by it,
-- and two sessions claiming the same intent would be two orders for one
-- payment — which the Order constraint would then refuse, far too late to
-- say anything useful about why.
CREATE UNIQUE INDEX "CheckoutSession_stripePaymentIntentId_key" ON "CheckoutSession"("stripePaymentIntentId");
