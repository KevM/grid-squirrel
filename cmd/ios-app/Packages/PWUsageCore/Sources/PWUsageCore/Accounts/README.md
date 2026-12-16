# Accounts

The pure contracts for native sign-in: the gate from `GET /api/auth/status`, the one-time email code
and the WebAuthn JSON for passkeys. Foundation only; no networking, UI or platform authorization.

- `AuthGate` and `AuthStatus` map a status response to where the owner goes next. The
  `X-Accounts-Sign-In` header, not the body's `reason`, says whether accounts are on.
- `OneTimeCode` normalizes the typed six-digit code.
- `WebAuthnJSON` decodes the server's passkey options and encodes the responses the server verifies.

**App side (later tasks):** the networking client and the sign-in UI live in the app, not here.

**Tests:** `Tests/PWUsageCoreTests/Accounts/`. Passkey option fixtures are in
`Tests/PWUsageCoreTests/Fixtures/Accounts/`, generated from `@simplewebauthn/server` with the server's
option shapes and a placeholder user name.
