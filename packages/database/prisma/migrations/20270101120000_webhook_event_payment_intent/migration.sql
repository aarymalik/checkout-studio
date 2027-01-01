-- Which payment a delivery is about.
--
-- stripe-integration.md § Reconciliation needs to tell an orphan charge from
-- a payment whose order is still on its way. The two look identical from the
-- listings -- a succeeded charge with no order of ours -- and differ in
-- exactly one place: a delivery that is being retried has a row here, and a
-- delivery that never arrived, which is the case that must be caught within
-- the hour, has none.
--
-- The payment intent was only ever inside `payload`, so asking that question
-- meant either a JSON path scan of a table that grows forever, or an
-- expression index tied to one payload shape. A column settles it, and the
-- caller fills it in: `packages/api` is where Stripe's shapes are understood,
-- and `packages/database` is two layers below it.
--
-- Nullable, and null for most rows on purpose. Only `payment_intent.*` events
-- carry the intent as `data.object.id`, and only `payment_intent.succeeded`
-- writes an order. A charge or dispute event names the intent one level down,
-- at `data.object.payment_intent`, and is left null because nothing asks --
-- filling it in would be a second extraction to keep correct for a question
-- no caller has.
--
-- Existing rows stay null. A delivery recorded before this column cannot be
-- found by intent, which reads as "no delivery in flight" and so as an orphan
-- charge. That is the safe direction to be wrong in, and it lasts only as long
-- as the retry window.
ALTER TABLE "WebhookEvent" ADD COLUMN "stripePaymentIntentId" TEXT;

-- Answering "is a delivery for this payment still coming". The intent leads
-- because it is near-unique and therefore does almost all of the work; the
-- status follows so that the few rows for one payment can be narrowed to the
-- ones neither processed nor abandoned without reading them.
--
-- Partial, because the column is null for most of the table. A delivery with
-- no intent can never answer this question, and indexing those rows would pay
-- for the majority of the table to support a lookup that never matches them.
-- Named so that it cannot collide with a name Prisma would generate, and
-- declared here only. `Page_projectId_slug_live_key` set that precedent: the
-- schema language has no way to say WHERE, so a partial index lives in the
-- migration and the schema does not pretend to hold it.
CREATE INDEX "WebhookEvent_paymentIntent_pending_idx"
    ON "WebhookEvent"("stripePaymentIntentId", "status")
    WHERE "stripePaymentIntentId" IS NOT NULL;
