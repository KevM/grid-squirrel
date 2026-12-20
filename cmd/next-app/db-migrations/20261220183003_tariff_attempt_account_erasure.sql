-- Migration: tariff_attempt_account_erasure
-- Created at: 2026-12-20T23:03:00.967Z

-- Preserve the shared home's write history and single-flight guard after departure.
BEGIN;
ALTER TABLE "TeslaTariffSyncAttempt" ALTER COLUMN user_id DROP NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
        WHERE conrelid = '"TeslaTariffSyncAttempt"'::regclass AND conname = 'tariff_attempt_user_fk') THEN
        ALTER TABLE "TeslaTariffSyncAttempt" ADD CONSTRAINT tariff_attempt_user_fk
            FOREIGN KEY (user_id) REFERENCES "User"(id) ON DELETE SET NULL NOT VALID;
    END IF;
END $$;
UPDATE "TeslaTariffSyncAttempt" a SET user_id = NULL
WHERE a.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u.id = a.user_id);
ALTER TABLE "TeslaTariffSyncAttempt" VALIDATE CONSTRAINT tariff_attempt_user_fk;
COMMIT;
