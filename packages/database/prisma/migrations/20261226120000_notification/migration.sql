-- Somewhere to put the half of a notice that is not an email.
--
-- stripe-integration.md § Disputes asks for the merchant to be "notified
-- immediately (email + in-app)", and the email half has been sent since the
-- dispute handler learned to send it. This is the other half, and it is what
-- database.md's single-column trade-off on Order.disputeStatus relies on:
-- one column cannot hold two disputes, so a second dispute raised after a
-- first was settled is told to the merchant by the handler rather than by
-- the row.
--
-- Deliberately generic. Disputes are the first caller and not the only one
-- in prospect -- a plan threshold crossed, a domain verified, a publish that
-- failed -- so nothing here is about payments.
--
-- `kind` is text rather than an enum, following AuditLog.action. An enum
-- would make every new kind a migration, which is a high price for a column
-- nothing joins on. The product layer mirrors it as a union instead, the way
-- it already mirrors DisputeStatus.
--
-- `projectId` carries no foreign key, also following AuditLog. A notice is
-- about what happened, and a project being deleted does not unhappen it --
-- the same reason the dispute lookups answer for a deleted project.
--
-- `userId` does cascade: a notice is *for* somebody, and one addressed to an
-- account that no longer exists is not a record of anything.
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "projectId" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- Newest first, for one person. Postgres reads the index backwards for the
-- ORDER BY, so one index serves the list and the lookup both.
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- The unread count, which a badge asks for on every page.
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

CREATE INDEX "Notification_projectId_idx" ON "Notification"("projectId");

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
