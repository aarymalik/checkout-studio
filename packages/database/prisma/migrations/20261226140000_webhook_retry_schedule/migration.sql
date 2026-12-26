-- When a failed delivery should be tried again, and when we stop.
--
-- stripe-integration.md § Retry & Backlog: "Our processing failures are
-- queued durably and retried independently, so a transient database error
-- does not depend on Stripe retrying." The durable queue is this table
-- already -- a failure has been written down since the handler first threw.
-- What was missing is when to come back to it.
--
-- `nextAttemptAt` rather than a last-attempted stamp the worker does
-- arithmetic on. One indexed comparison answers "what is due", which is the
-- only question a worker asks, and the backoff is then decided once where
-- the failure is recorded instead of again in every reader.
--
-- `abandoned` is a status of its own rather than a failed row with no next
-- attempt. Whoever is reading this table at three in the morning should not
-- have to infer "we have stopped trying" from a null, and a count of them is
-- the alert worth having.
--
-- Added as a value only. Postgres will not let a new enum value be used in
-- the transaction that creates it, and nothing here needs to: the first row
-- to carry it is written by the application, later.
ALTER TYPE "WebhookStatus" ADD VALUE 'abandoned';

-- Null on a row nobody has failed, and null again once it is abandoned.
-- Neither is due, which is exactly what the worker's query asks.
ALTER TABLE "WebhookEvent" ADD COLUMN "nextAttemptAt" TIMESTAMP(3);

-- What is due, for one status. The worker reads nothing else, and the
-- existing index on status alone cannot narrow it.
CREATE INDEX "WebhookEvent_status_nextAttemptAt_idx"
    ON "WebhookEvent"("status", "nextAttemptAt");
