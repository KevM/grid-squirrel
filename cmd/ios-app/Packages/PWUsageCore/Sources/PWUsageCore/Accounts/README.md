# Accounts

The pure contracts for native sign-in: the gate from `GET /api/auth/status`, the one-time email code
and the WebAuthn JSON for passkeys. Foundation only; no networking, UI or platform authorization.

- `OfflineAccess` bounds cached home viewing and widget timelines after a successful site check.
- `OfflineGrantDecision` distinguishes a locked grant from invalid account data at launch and during use.
- `HomeNetworkPath` tracks connection changes that can invalidate a site check.
- `AuthGate` and `AuthStatus` map a status response to where the owner goes next. The
  `X-Accounts-Sign-In` header, not the body's `reason`, says whether accounts are on.
- `OneTimeCode` normalizes the typed six-digit code.
- `AuthorizedHomes` resolves the displayed and saved home and reconciles membership notices.
- `WebAuthnJSON` decodes the server's passkey options and encodes the responses the server verifies.

[Accounts presentation](../../PWUsagePresentation/Accounts/) owns the sign-in and settings models,
their API protocols and display rules. The app implements the protocols with `PWUsageAPI`,
`SystemPasskeyAuthorizer` and `PasskeyPreference`.

**Tests:** `Tests/PWUsageCoreTests/Accounts/`. Passkey option fixtures are in
`Tests/PWUsageCoreTests/Fixtures/Accounts/`, generated from `@simplewebauthn/server` with the server's
option shapes and a placeholder user name.
