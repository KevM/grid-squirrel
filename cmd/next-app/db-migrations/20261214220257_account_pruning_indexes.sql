-- Migration: account_pruning_indexes
-- Created at: 2026-12-15T04:02:57.894Z

-- Each sign-in email prunes expired challenges and old rate-limit windows.
CREATE INDEX IF NOT EXISTS idx_email_challenge_expires_at ON "EmailChallenge" (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limit_window_start ON "AuthRateLimit" (window_start);
