-- Somewhere to write down what reconciliation found.
--
-- stripe-integration.md § Reconciliation: "Idempotency and verification
-- reduce the chance of divergence. Reconciliation guarantees we notice it."
-- Noticing is only half of it -- the spec also asks for "discrepancies
-- written to a reconciliation report", because an orphan charge means a
-- customer paid and we have no record, and that is a thing somebody has to
-- be able to look up afterwards rather than find in a log that has rotated.
--
-- Two tables, because a run that found nothing is a record worth keeping.
-- Without it, "no discrepancies" and "the job never ran" look identical,
-- which is the failure mode the hourly job exists to rule out: an
-- environment where nothing is checked looks exactly like one where
-- everything is fine.
--
-- A run is per connected account, not per invocation. The spec reconciles
-- "for each connected account with activity in the window", and the question
-- worth answering later is whether *this merchant* was checked -- which a
-- row per account answers and a row per job does not. The invocation is
-- recoverable from the window the rows share.
--
-- `failed` is an outcome for the same reason. One account's charges being
-- unreadable is not a reason to record nothing about it; a run that threw
-- and left no row would be indistinguishable from an account nobody looked
-- at.
--
-- A run is written once, when it is over, which is why `finishedAt` is not
-- null and `startedAt` has no default -- both are passed, and the pair is
-- how long the account took. Opening a row first and closing it later would
-- buy the case where the process is killed mid-account, at the price of an
-- outcome column that means nothing yet and rows left open for ever that
-- something has to interpret. Every failure the process survives is already
-- a `failed` row, and the window after this one checks the account again.
--
-- Both enums are enums, unlike Notification.kind. That column was text
-- because an enum makes every new kind a migration and nothing joined on it.
-- These are the opposite on both counts: the sets are closed, fixed by the
-- comparison rather than by whatever the product grows next, and the whole
-- point is to filter and count on them -- "any orphan charge pages on-call"
-- is a query.
CREATE TYPE "ReconciliationOutcome" AS ENUM ('clean', 'discrepant', 'failed');

CREATE TYPE "DiscrepancyKind" AS ENUM (
    'orphan_charge',
    'phantom_order',
    'amount_mismatch',
    'refund_missing'
);

CREATE TABLE "ReconciliationRun" (
    "id" TEXT NOT NULL,
    "stripeAccountId" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "outcome" "ReconciliationOutcome" NOT NULL,
    "chargesChecked" INTEGER NOT NULL,
    "ordersChecked" INTEGER NOT NULL,
    "lastError" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReconciliationDiscrepancy" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "kind" "DiscrepancyKind" NOT NULL,
    "stripeChargeId" TEXT,
    "orderId" TEXT,
    "stripeAmount" INTEGER,
    "recordedAmount" INTEGER,
    "currency" TEXT NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReconciliationDiscrepancy_pkey" PRIMARY KEY ("id")
);

-- Was this merchant checked, and when. The index that answers the question
-- the per-account row exists for.
CREATE INDEX "ReconciliationRun_stripeAccountId_windowStart_idx"
    ON "ReconciliationRun"("stripeAccountId", "windowStart");

-- Everything that was not clean, newest first. What a dashboard panel and an
-- on-call query both start from.
CREATE INDEX "ReconciliationRun_outcome_startedAt_idx"
    ON "ReconciliationRun"("outcome", "startedAt");

CREATE INDEX "ReconciliationDiscrepancy_runId_idx"
    ON "ReconciliationDiscrepancy"("runId");

-- Counting one kind over a period: the orphan charges, which page.
CREATE INDEX "ReconciliationDiscrepancy_kind_detectedAt_idx"
    ON "ReconciliationDiscrepancy"("kind", "detectedAt");

-- A discrepancy without the run that found it is not a record of anything,
-- so this one cascades.
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "ReconciliationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- `orderId` carries no foreign key, following Notification and AuditLog. A
-- discrepancy is a record of what was observed at a moment, and an order
-- removed afterwards does not unobserve it -- while a cascade would delete
-- the evidence that something was wrong with that very order.
