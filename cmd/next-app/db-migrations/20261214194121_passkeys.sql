-- Migration: passkeys
-- Created at: 2026-12-15T01:41:21.610Z

-- A WebAuthn credential. `id` is the credential ID (base64url) the browser sends back; `public_key`
-- is the COSE key. The counter is a bigint because some authenticators count past 2^31.
CREATE TABLE IF NOT EXISTS "Passkey" (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
    public_key bytea NOT NULL,
    counter bigint NOT NULL,
    transports text[] NULL,
    backed_up boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NULL
);
CREATE INDEX IF NOT EXISTS idx_passkey_user_id ON "Passkey" (user_id);

-- One registration or authentication ceremony's challenge. Single use, five minutes.
CREATE TABLE IF NOT EXISTS "WebAuthnChallenge" (
    id uuid PRIMARY KEY,
    purpose text NOT NULL CHECK (purpose IN ('register', 'authenticate')),
    user_id text NULL REFERENCES "User"(id) ON DELETE CASCADE,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz NULL
);

-- The WebAuthn user handle: 32 random bytes, base64url, set on first registration. It is never the
-- user id, because legacy ids are email addresses and the handle is visible to authenticators.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS webauthn_user_handle text NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_webauthn_user_handle ON "User" (webauthn_user_handle);

ALTER TABLE "Passkey" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "Passkey" FROM PUBLIC;
REVOKE ALL ON "Passkey" FROM anon;
REVOKE ALL ON "Passkey" FROM authenticated;
GRANT ALL ON "Passkey" TO service_role;

ALTER TABLE "WebAuthnChallenge" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "WebAuthnChallenge" FROM PUBLIC;
REVOKE ALL ON "WebAuthnChallenge" FROM anon;
REVOKE ALL ON "WebAuthnChallenge" FROM authenticated;
GRANT ALL ON "WebAuthnChallenge" TO service_role;
