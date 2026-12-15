-- Migration: user_tesla_email_rerun
-- Created at: 2026-12-15T03:47:06.178Z

-- Older instances may have written an unverified address after the first split.
-- Keep any Tesla address already supplied by a newer instance.
UPDATE "User"
SET tesla_email = COALESCE(tesla_email, email), email = NULL
WHERE email_verified_at IS NULL AND email IS NOT NULL;
