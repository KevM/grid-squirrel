-- Migration: user_connection_client
-- Created at: 2026-12-14T14:10:54.038Z

-- Record which Tesla developer app issued each account's tokens. A refresh
-- token only works against the app that issued it, so every refresh and every
-- consent link must use the account's app. Existing accounts all came from the
-- original app. Ids are generic strings so other data sources can reuse the
-- column. No new table, so no RLS change: "User" keeps its existing policy.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS connection_client text NOT NULL DEFAULT 'tesla:pwusage';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_connection_client_check' AND conrelid = '"User"'::regclass
  ) THEN
    ALTER TABLE "User" ADD CONSTRAINT user_connection_client_check
      CHECK (connection_client IN ('tesla:pwusage', 'tesla:gridsquirrel'));
  END IF;
END $$;
