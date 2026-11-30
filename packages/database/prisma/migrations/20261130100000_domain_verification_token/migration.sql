-- A domain now carries the token a merchant puts in DNS to prove it is
-- theirs. Added in three steps rather than as one NOT NULL column: a
-- straight add fails on any table that already holds a row, and this one
-- does in every environment that has ever added a domain.
--
-- Existing rows get a token they can verify against. A domain added before
-- this existed was never verified by DNS, so it has nothing to lose by
-- being given a record to create.
ALTER TABLE "Domain" ADD COLUMN "verificationToken" TEXT;

UPDATE "Domain" SET "verificationToken" = gen_random_uuid()::text WHERE "verificationToken" IS NULL;

ALTER TABLE "Domain" ALTER COLUMN "verificationToken" SET NOT NULL;
