-- Raise the default monthly token limit from 100,000 to 250,000.
ALTER TABLE "User" ALTER COLUMN "monthlyTokenLimit" SET DEFAULT 250000;

-- Existing accounts still on the old default move up; custom limits are left alone.
UPDATE "User" SET "monthlyTokenLimit" = 250000 WHERE "monthlyTokenLimit" = 100000;
