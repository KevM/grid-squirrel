-- Migration: trmnl_token_fingerprint
-- Created at: 2026-12-12T18:29:33.152Z


ALTER TABLE "TrmnlInstallation" ADD COLUMN IF NOT EXISTS access_token_fp text;
