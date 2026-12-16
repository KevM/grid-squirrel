# Accounts piece 5: iOS sign-in with email and passkeys — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the accounts switch on, the iOS app signs in natively by email + code or passkey, follows the server's gate (confirm email, connect or reconnect Tesla), and connects Tesla to the signed-in account through a connect ticket; with the switch off it behaves exactly as today.

**Architecture:** The app calls the existing web JSON endpoints with its `URLSession` (they already set `site_auth` in the shared cookie jar). Pure contracts (gate mapping, code normalisation, WebAuthn JSON mapping) live in a new `PWUsageCore/Accounts` domain; networking, `ASAuthorization` and SwiftUI live in the app. The server gains an AASA file, a `passkeys` flag on the signed-out status, and a single-use mobile connect ticket that `/login` and the Tesla callback honour for mobile attempts.

**Tech Stack:** Next.js 16 App Router (TypeScript, Vitest, `pg`), Swift 6 / SwiftUI, AuthenticationServices, XcodeGen (`project.yml`).

**Spec:** `docs/superpowers/specs/2026-12-15-accounts-ios-design.md` (parent: `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md`).

## Global Constraints

- Switch off (`ACCOUNTS_SIGN_IN` not `on`): every existing server response body and every existing app flow is unchanged.
- Web verify: `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build` from `cmd/next-app`. No `any`.
- iOS verify: `./cmd/ios-app/lint.sh` reports zero (SwiftFormat + SwiftLint `--strict`), zero compiler warnings, and `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./cmd/ios-app/run-tests.sh --quick` passes. Never add a SwiftLint baseline entry or `swiftlint:disable`.
- Read the folder `README.md` before editing and keep it true in the same change; a new core domain gets a README, a `Package.swift` `exclude` entry and an `ARCHITECTURE.md` row.
- Copy follows `docs/voice-and-terms.md`; switch on, never "Sign in with Tesla" (use "Connect Tesla" / "Reconnect Tesla").
- Code field: one `TextField`, `.textContentType(.oneTimeCode)`, `.keyboardType(.numberPad)`, strips spaces and dashes, auto-submits at six digits.
- Logs (server and app) never contain emails, codes, tickets, tokens or passkey material; server events carry `accountFingerprint` only.
- Apple team id `6HQGHHRK87`, bundle id `fm.rodeo.pwusage` (from `cmd/ios-app/project.yml`).
- Commits: `git -C <worktree> -c commit.gpgsign=false commit`, trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A connect ticket for one account used after that account signed out everywhere** (session_version bumped): `/login` refuses with the mobile `connect_unavailable` error and never runs a plain Tesla sign-in. Test in Task 4.
2. **A pasted code with spaces, a dash or 7+ digits**: normalised to six digits when exactly six remain, otherwise rejected without a request. Test in Task 5.
3. **The app returns to the foreground after the email was unconfirmed or Tesla disconnected elsewhere**: the gate is re-read and the right screen shows. Test in Task 7.
4. **Passkey sheet cancelled by the person**: no error message, the sign-in screen stays as it was. Test in Task 9.
5. **A Tesla connect refused because the Tesla login belongs to another confirmed account**: the app shows the refusal copy and keeps the signed-in session. Test in Task 10.

---

### Task 1: Apple app-site association and the passkeys flag on status

**Files:**
- Create: `cmd/next-app/src/app/.well-known/apple-app-site-association/route.ts`, `.../route.test.ts`
- Modify: `cmd/next-app/src/app/api/auth/status/route.ts`, `cmd/next-app/src/app/api/auth/status/route.test.ts`
- Modify: `Authentication.md` (new "iOS sign-in (accounts on)" subsection: AASA, status flag)

**Interfaces:**
- Produces: `GET /.well-known/apple-app-site-association` → 200 `application/json` body exactly `{"webcredentials":{"apps":["6HQGHHRK87.fm.rodeo.pwusage"]}}`, `Cache-Control: public, max-age=3600`, any host.
- Produces: switch on, the signed-out/session-expired 401 body gains `passkeys: boolean` (`passkeysAvailable(request)`); switch off bodies unchanged.

- [ ] **Step 1: Failing tests.** `apple-app-site-association/route.test.ts`: `it('serves the webcredentials app id as JSON on any host')` asserting status 200, `content-type` starts with `application/json`, body deep-equals the object above, for hosts `beta.gridsquirrel.app` and `gridsquirrel.app`. `status/route.test.ts`: `it('adds passkeys to the signed-out body when the switch is on')` (stub `ACCOUNTS_SIGN_IN=on`, `WEBAUTHN_RP_ID=beta.gridsquirrel.app`, request host `beta.gridsquirrel.app` → `{ error: 'Unauthorized', reason: 'signed-out', passkeys: true }`; host `pwusagebeta.fm.rodeo` → `passkeys: false`) and `it('keeps the switch-off signed-out body unchanged')` (body has no `passkeys`, no `reason`).
- [ ] **Step 2: Run** `npx vitest run src/app/.well-known/apple-app-site-association src/app/api/auth/status` — FAIL.
- [ ] **Step 3: Implement.** The AASA route is a static `GET` (`export const dynamic = 'force-static'` is fine). Pass the `NextRequest` into the status handler so it can call `passkeysAvailable(request)`.
- [ ] **Step 4: Run** the same command — PASS. Update `Authentication.md`.
- [ ] **Step 5: Commit** `feat(accounts): apple-app-site-association and passkeys flag for the iOS app`.

### Task 2: Mobile connect ticket storage

**Files:**
- Create: `cmd/next-app/db-migrations/<timestamp>_mobile_connect_ticket.sql`
- Create: `cmd/next-app/src/lib/accounts/mobile-connect-ticket-repo.ts`, `.test.ts`, `.postgres.test.ts`
- Modify: `cmd/next-app/src/lib/accounts/README.md`

**Interfaces:**
- Produces: table `"MobileConnectTicket"` (`ticket_hash text PRIMARY KEY`, `user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE`, `session_version integer NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `expires_at timestamptz NOT NULL`, `consumed_at timestamptz`), RLS enabled, PUBLIC/anon/authenticated revoked, service_role granted, index on `expires_at` — same shape as `20261215134634_session_carryover.sql`.
- Produces: `createMobileConnectTicket(input: { userId: string; sessionVersion: number }): Promise<string>` (43-char base64url, stored as SHA-256, expires in 5 minutes, deletes rows expired over a day ago) and `claimMobileConnectTicket(ticket: string): Promise<{ ok: true; userId: string; sessionVersion: number } | { ok: false; reason: 'unknown' | 'used' | 'expired' }>` (one conditional `UPDATE … SET consumed_at = now() WHERE ticket_hash = $1 AND consumed_at IS NULL AND expires_at > now() RETURNING …`, then a lookup to tell `used` from `expired` from `unknown`). Reuse `hashCarryoverSecret` / `newCarryoverSecret` from `session-carryover-repo.ts`.

- [ ] **Step 1: Failing tests.** Postgres: `it('claims a ticket once')` (second claim → `{ ok: false, reason: 'used' }`), `it('refuses an expired ticket')` (set `expires_at` in the past → `expired`), `it('refuses an unknown ticket')`, `it('allows exactly one of two concurrent claims')` (`Promise.all` of two claims → one ok), `it('deletes tickets with the account')`. Unit: `it('stores only the hash')` (mocked pool sees no raw ticket).
- [ ] **Step 2: Run** `npm run test:compact -- src/lib/accounts/mobile-connect-ticket-repo.postgres.test.ts` and `npx vitest run src/lib/accounts/mobile-connect-ticket-repo.test.ts` — FAIL.
- [ ] **Step 3: Implement** the migration and repo.
- [ ] **Step 4: Run** both — PASS. Update the folder README.
- [ ] **Step 5: Commit** `feat(accounts): single-use mobile connect tickets`.

### Task 3: `POST /api/mobile/connect-ticket`

**Files:**
- Create: `cmd/next-app/src/app/api/mobile/connect-ticket/route.ts`, `.test.ts`
- Modify: `docs/operations/observability.md` (ticket events)

**Interfaces:**
- Consumes: `createMobileConnectTicket` (Task 2), `getCurrentSession()`.
- Produces: switch off → 404 `{ error: 'not_found' }`; cross-origin → 403; no session → 401 `{ error: 'unauthorized' }`; else 200 `{ ticket }` with `Cache-Control: no-store`, logging `accounts.mobile-connect-ticket.issued { account }`.

- [ ] **Step 1: Failing tests** for each status above, plus `it('never logs the ticket')`.
- [ ] **Step 2: Run** `npx vitest run src/app/api/mobile/connect-ticket` — FAIL.
- [ ] **Step 3: Implement** with `observeRoute('/api/mobile/connect-ticket', …)`.
- [ ] **Step 4: Run** — PASS. Document the events (`issued`, `redeemed`, `rejected { reason: unknown | used | expired | stale_session }`) in `observability.md`.
- [ ] **Step 5: Commit** `feat(accounts): issue a mobile connect ticket to the signed-in app`.

### Task 4: `/login` and the Tesla callback honour the ticket for mobile attempts

**Files:**
- Modify: `cmd/next-app/src/app/login/route.ts`, `cmd/next-app/src/app/login/route.test.ts`
- Modify: `cmd/next-app/src/lib/tesla-login-attempt.ts` (attempt gains `connectSessionVersion?: number`)
- Modify: `cmd/next-app/src/lib/mobile-login-callback.ts` (error codes `connect_unavailable`, `connect_refused`; optional `reason` param)
- Modify: `cmd/next-app/src/app/auth/tesla-callback/route.ts`, `cmd/next-app/src/app/auth/tesla-callback/route.test.ts`
- Modify: `Authentication.md` (mobile connect flow), `DesignDecisions.md` (why a ticket: the sheet does not share the app's cookies)

**Interfaces:**
- Consumes: `claimMobileConnectTicket` (Task 2), `UserRepo.getAuthState`, existing `decideProviderConnect`, `foldEmptyAccount`, `getConnectAccountSummary`, `createMobileLoginHandoff`.
- Produces: `/login?mobile_challenge=…&mobile_state=…&connect_ticket=…` with the switch on: claims the ticket; on `ok` and a current, active `session_version` stores `connectUserId` + `connectSessionVersion` in the attempt and logs `accounts.mobile-connect-ticket.redeemed`; otherwise logs `rejected { reason }` and returns `mobileCallbackResponse({ error: 'connect_unavailable', state })`. A `connect_ticket` with the switch off, or without the mobile parameters, is ignored/refused exactly as an invalid mobile request today (400).
- Produces: in the callback, a mobile attempt with `connectUserId` runs the same connect decision as the web (same / fold / refuse) using `connectSessionVersion`; a refusal returns `mobileCallbackResponse({ error: 'connect_refused', reason, state })` with `reason` one of `owned_by_confirmed_account | signed_in_account_not_empty | resolved_account_inactive | no_energy_products | identity_conflict` (no masked email); success issues the handoff for the resolved account (the fold target after a fold) exactly as today.

- [ ] **Step 1: Failing tests.** `/login`: `it('binds a mobile attempt to the ticket's account')`, `it('refuses a used, expired or unknown ticket with connect_unavailable and never redirects to Tesla')` (`it.each` over the three reasons), `it('refuses a ticket whose session_version moved on')` (→ `stale_session`), `it('ignores connect_ticket on a web login')`. Callback: `it('connects the ticket's account and hands off its session')`, `it('folds an empty ticket account into the Tesla account and hands off the fold target')`, `it('returns connect_refused with the reason when the Tesla login belongs to another confirmed account')`, `it('refuses when the account signed out everywhere during the Tesla exchange')`. Existing mobile sign-in tests stay green unchanged.
- [ ] **Step 2: Run** `npx vitest run src/app/login src/app/auth/tesla-callback` — FAIL.
- [ ] **Step 3: Implement.** Factor the web connect block in the callback so the web and mobile paths share the decision; they differ only in how a refusal or stale session is answered (web: notice cookie + redirect; mobile: `mobileCallbackResponse`).
- [ ] **Step 4: Run** the full web verify (Global Constraints) — PASS. Update the docs.
- [ ] **Step 5: Commit** `feat(accounts): mobile Tesla connect through a connect ticket`.

### Task 5: Core `Accounts` domain (gate, code, WebAuthn JSON)

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/Accounts/AuthGate.swift`, `OneTimeCode.swift`, `WebAuthnJSON.swift`, `README.md`
- Create: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Accounts/AuthGateTests.swift`, `OneTimeCodeTests.swift`, `WebAuthnJSONTests.swift`
- Modify: `cmd/ios-app/Packages/PWUsageCore/Package.swift` (exclude the README), `cmd/ios-app/ARCHITECTURE.md` (domain row)

**Interfaces:**
- Produces: `public enum AuthGate: Equatable, Sendable { case ready, teslaSignIn, signIn(passkeysAvailable: Bool), confirmEmail, connectTesla, reconnectTesla }` and `public static func from(statusCode: Int, body: Data?) -> AuthGate?` — 204 → `.ready`; 401 with a `reason` → `.signIn(passkeysAvailable: body.passkeys ?? false)`; 401 without `reason` (switch off) → `.teslaSignIn`; 409 `reason == "email-unconfirmed"` → `.confirmEmail`; `"tesla-connect"` → `.connectTesla`; `"tesla-reconnect"`, or 409 without `reason` (switch off) → `.reconnectTesla`; any other status → `nil` (the caller keeps its current screen).
- Produces: `public enum OneTimeCode { public static func normalized(_ input: String) -> String? }` — strips whitespace and `-`, returns the string only when exactly six ASCII digits remain.
- Produces: `public enum WebAuthnJSON` with `public struct AssertionOptions: Decodable { challenge: Data; rpId: String; allowCredentialIDs: [Data] }`, `public struct RegistrationOptions: Decodable { challenge: Data; rpId: String; userID: Data; userName: String; excludeCredentialIDs: [Data] }` (decoding the `@simplewebauthn/server` options JSON, base64url fields), and `public static func assertionResponse(credentialID: Data, clientDataJSON: Data, authenticatorData: Data, signature: Data, userHandle: Data?) -> Data` / `registrationResponse(credentialID: Data, clientDataJSON: Data, attestationObject: Data) -> Data` producing `AuthenticationResponseJSON` / `RegistrationResponseJSON` (`id` and `rawId` base64url, `type: "public-key"`, `response` fields base64url, `clientExtensionResults: {}`, `authenticatorAttachment: "platform"`).

- [ ] **Step 1: Failing tests.** `AuthGateTests`: one test per mapping row above, plus `testSwitchOffSignedOutIsTeslaSignIn` (`401`, body `{"error":"Unauthorized"}` → `.teslaSignIn`) and `testUnknownStatusIsNil` (`500` → `nil`). `OneTimeCodeTests`: `"123456"`, `" 123 456 "`, `"123-456"` → `"123456"`; `"12345"`, `"1234567"`, `"12a456"`, `"١٢٣٤٥٦"` (Arabic-Indic digits) → `nil`. `WebAuthnJSONTests`: decode a captured options fixture from `generateAuthenticationOptions` / `generateRegistrationOptions` (commit the fixtures under `Tests/.../Accounts/Fixtures`), and round-trip the response builders against expected JSON.
- [ ] **Step 2: Run** `./cmd/ios-app/run-core-tests.sh` — FAIL.
- [ ] **Step 3: Implement** the three files (Foundation only).
- [ ] **Step 4: Run** — PASS; `./cmd/ios-app/lint.sh` zero.
- [ ] **Step 5: Commit** `feat(ios): accounts core — gate, one-time code, WebAuthn JSON`.

### Task 6: Accounts API client, hosts, entitlements and the presentation anchor

**Files:**
- Create: `cmd/ios-app/PWUsage/Networking/AccountsAPI.swift`, `cmd/ios-app/PWUsage/Networking/PWUsageAPI+Accounts.swift`
- Create: `cmd/ios-app/PWUsage/Authentication/PresentationAnchor.swift`
- Create: `cmd/ios-app/PWUsageTests/PWUsageAPITests+Accounts.swift`
- Modify: `cmd/ios-app/project.yml`, `cmd/ios-app/PWUsage/PWUsage.entitlements`, `cmd/ios-app/PWUsage/Authentication/MobileAuthService.swift` (use `PresentationAnchor.current()`), `cmd/ios-app/PWUsageTests/AppConfigurationTests.swift`

**Interfaces:**
- Consumes: `AuthGate`, `WebAuthnJSON` (Task 5).
- Produces: `protocol AccountsAPI: Sendable` implemented by `PWUsageAPI`:
  - `func authGate() async throws -> AuthGate?` (GET `/api/auth/status`, never throws `signInRequired` for 401)
  - `func startEmailSignIn(email: String) async throws -> String` (challenge id; POST `/api/auth/email/start` `{ email }`)
  - `func verifyEmailSignIn(challengeID: String, code: String) async throws` (POST `/api/auth/email/verify` `{ challengeId, code }` — the route parses `code` into its proof; check `parse-challenge-proof.ts`)
  - `func startEmailConfirmation(email: String) async throws -> String` / `func verifyEmailConfirmation(challengeID: String, code: String) async throws` (`/api/account/email`, `/api/account/email/verify`)
  - `func passkeySignInOptions() async throws -> Data` / `func verifyPasskeySignIn(_ response: Data) async throws` (`/api/auth/passkey/options`, `/verify`)
  - `func passkeyRegistrationOptions() async throws -> Data` / `func registerPasskey(_ response: Data) async throws` (`/api/account/passkeys/registration-options`, `/registration`)
  - `func connectTicket() async throws -> String` (POST `/api/mobile/connect-ticket`)
  - Errors: `enum AccountsAPIError: Error, Equatable { case invalidEmail, wrongCode, expired, tooManyAttempts, retryLater(Date), unavailable, rejected(statusCode: Int) }`, mapped from the server's `error` strings (`invalid_email`, `invalid`/`wrong_code`, `expired`/`used`, `too_many_attempts`, `retry_later` + `retryAfter`, `temporarily_unavailable`).
- Produces: `@MainActor enum PresentationAnchor { static func current() -> ASPresentationAnchor }` — the key window of the foreground-active `UIWindowScene`, else that scene's first window, else the first window of any connected scene; `ASPresentationAnchor()` only when there is no window at all.
- `project.yml`: `PWUSAGE_DEBUG_API_ORIGIN: https://beta.gridsquirrel.app`; new `PWUSAGE_PASSKEY_DOMAIN` = `beta.gridsquirrel.app` (Debug, DebugOptimized) and `gridsquirrel.app` (Release). Entitlements: `com.apple.developer.associated-domains` = `["webcredentials:$(PWUSAGE_PASSKEY_DOMAIN)"]`. Release `PWUSAGE_API_ORIGIN` stays `https://pwusage.fm.rodeo`.

- [ ] **Step 1: Failing tests** (stubbed `URLProtocol`, as in `PWUsageAPITests`): request path, method, JSON body and decoded result for each call; `testAuthGateMapsSignedOutWithoutThrowing`; `testRetryLaterCarriesTheDate`; `testWrongCodeMapsToWrongCode`; `testRequestsSendNoOriginHeader`. `AppConfigurationTests`: `testDebugFallbackIsBetaGridSquirrel` once `debugFallbackAPIOrigin` becomes `https://beta.gridsquirrel.app`.
- [ ] **Step 2: Run** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./cmd/ios-app/run-tests.sh --quick` — FAIL.
- [ ] **Step 3: Implement**; run `./cmd/ios-app/generate.sh` after `project.yml`, and re-apply the sandbox origin if `dev.sh` uses it (see `cmd/next-app/README.md`).
- [ ] **Step 4: Run** tests and lint — PASS/zero.
- [ ] **Step 5: Commit** `feat(ios): accounts API client, beta host, passkey entitlement, stable presentation anchor`.

### Task 7: Gate in the app model and root view

**Files:**
- Modify: `cmd/ios-app/PWUsage/App/PWUsageAppModel.swift`, `cmd/ios-app/PWUsage/App/PWUsageRootView.swift`
- Create: `cmd/ios-app/PWUsageTests/PWUsageAppModelGateTests.swift`

**Interfaces:**
- Consumes: `AccountsAPI.authGate()` (Task 6), `AuthGate` (Task 5).
- Produces: `@Published private(set) var gate: AuthGate?` on `PWUsageAppModel` and `func refreshGate() async`, called from `bootstrap()`, from `scenePhaseChanged(isActive: true)` and after every sign-in, confirmation or connect. `nil` (network failure or unknown status) keeps the current screen. `.ready` runs today's signed-in path; `.teslaSignIn` shows today's `SignInView`; `.signIn`, `.confirmEmail`, `.connectTesla`, `.reconnectTesla` route to the screens of Tasks 8–10. Until Tasks 8–10 land, those four cases route to today's `SignInView`; each later task replaces its case.
- Demo mode never calls `refreshGate()`.

- [ ] **Step 1: Failing tests** with a fake `AccountsAPI`: `testBootstrapReadsTheGate`, `testForegroundRereadsTheGate` (gate flips from `.ready` to `.confirmEmail` between activations), `testNilGateKeepsTheCurrentScreen`, `testSwitchOffSignedOutShowsTeslaSignIn`, `testDemoModeNeverReadsTheGate`.
- [ ] **Step 2: Run** quick tests — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests and lint — PASS/zero.
- [ ] **Step 5: Commit** `feat(ios): follow the server's sign-in gate`.

### Task 8: Email sign-in and confirm-email screens

**Files:**
- Create: `cmd/ios-app/PWUsage/Authentication/EmailCodeModel.swift`
- Create: `cmd/ios-app/PWUsage/Views/Auth/AccountSignInView.swift`, `EmailCodeView.swift`, `ConfirmEmailView.swift`
- Create: `cmd/ios-app/PWUsageTests/EmailCodeModelTests.swift`
- Modify: `cmd/ios-app/PWUsage/App/PWUsageRootView.swift`, `cmd/ios-app/PWUsage/Views/Auth/README.md` if present (else the nearest parent README)

**Interfaces:**
- Consumes: `AccountsAPI` email calls (Task 6), `OneTimeCode.normalized` (Task 5), `PWUsageAppModel.refreshGate()` (Task 7).
- Produces: `@MainActor final class EmailCodeModel: ObservableObject` with `enum Purpose { case signIn, confirmEmail }`, `@Published var email`, `@Published var code`, `@Published private(set) var step: Step` (`.enterEmail`, `.enterCode(challengeID: String)`, `.done`), `@Published private(set) var message: String?`, `func sendCode() async`, `func codeChanged() async` (auto-submits when `OneTimeCode.normalized(code)` is non-nil), `func sendNewCode() async`. Messages: wrong code → "That code didn't work. Check it and try again."; expired/used → "That code expired. Send a new one."; too many attempts → "Too many tries. Send a new code."; retry later → "Try again in a minute." (or the time left, rounded up to minutes); unavailable → "Email sign-in is unavailable right now. Try again soon.".
- `AccountSignInView`: title "Sign in", buttons **Continue with email** and (when `passkeysAvailable`) **Sign in with a passkey** (wired in Task 9). `ConfirmEmailView`: title "Confirm your email", body "Confirm an email address to keep using Grid Squirrel. We'll send you a code." (the web `SignInRequired` copy). Both use `EmailCodeView` for the code step with the Global Constraints field rules.

- [ ] **Step 1: Failing tests:** `testSendCodeMovesToEnterCode`, `testPastedCodeWithSpacesAutoSubmits`, `testSixDigitsAutoSubmitOnceOnly` (typing a 7th digit does not resubmit), `testWrongCodeKeepsTheCodeStepWithMessage`, `testExpiredCodeOffersANewCode`, `testConfirmPurposeCallsTheAccountEndpoints`, `testSuccessRefreshesTheGate`.
- [ ] **Step 2: Run** quick tests — FAIL.
- [ ] **Step 3: Implement** the model and views; route `.signIn` and `.confirmEmail` in the root view.
- [ ] **Step 4: Run** tests and lint — PASS/zero.
- [ ] **Step 5: Commit** `feat(ios): sign in and confirm email with a code`.

### Task 9: Passkeys — sign-in and the one-time offer

**Files:**
- Create: `cmd/ios-app/PWUsage/Authentication/PasskeyService.swift`, `cmd/ios-app/PWUsage/Views/Auth/PasskeyOfferView.swift`
- Create: `cmd/ios-app/PWUsageTests/PasskeyServiceTests.swift`
- Modify: `AccountSignInView.swift`, `EmailCodeModel.swift` (offer after a successful `.signIn`), `PWUsageRootView.swift`

**Interfaces:**
- Consumes: `WebAuthnJSON` (Task 5), passkey `AccountsAPI` calls and `PresentationAnchor` (Task 6).
- Produces: `protocol PasskeyAuthorizing: Sendable { @MainActor func assert(_ options: WebAuthnJSON.AssertionOptions) async throws -> Data; @MainActor func register(_ options: WebAuthnJSON.RegistrationOptions) async throws -> Data }` (returns the response JSON), system implementation `SystemPasskeyAuthorizer` using `ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier:)` and `ASAuthorizationController` with `PresentationAnchor.current()`; `enum PasskeyError: Error, Equatable { case cancelled, failed }` (`ASAuthorizationError.canceled` → `.cancelled`).
- Produces: `@MainActor final class PasskeyService` with `func signIn() async throws` (options → assert → verify → `refreshGate()`) and `func register() async throws`.
- Offer: after the first successful email sign-in when `passkeysAvailable`, show `PasskeyOfferView` ("Use Face ID next time?", **Use Face ID** / **Not now**) unless `UserDefaults` key `accounts.passkeyOfferSeen` is true; either choice sets it. A registration error shows "Could not save the passkey. You can add one later from your account." and continues.

- [ ] **Step 1: Failing tests** with a fake authorizer and fake API: `testSignInSendsTheAssertionAndRefreshesTheGate`, `testCancelledSheetShowsNoMessage`, `testOfferShowsOncePerDevice`, `testOfferSkippedWhenPasskeysUnavailable`, `testRegistrationFailureContinues`.
- [ ] **Step 2: Run** quick tests — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests and lint — PASS/zero.
- [ ] **Step 5: Commit** `feat(ios): passkey sign-in and the one-time Face ID offer`.

### Task 10: Connect and reconnect Tesla from the app

**Files:**
- Modify: `cmd/ios-app/PWUsage/Authentication/MobileAuthService.swift`, `cmd/ios-app/PWUsage/App/PWUsageAppModel.swift`
- Create: `cmd/ios-app/PWUsage/Views/Auth/ConnectTeslaView.swift`, `cmd/ios-app/PWUsageTests/MobileAuthConnectTests.swift`
- Modify: `PWUsageRootView.swift`

**Interfaces:**
- Consumes: `AccountsAPI.connectTicket()` (Task 6), server errors `connect_unavailable` / `connect_refused` + `reason` (Task 4).
- Produces: `MobileAuthService.connectTesla(ticket: String) async throws` — the same sheet flow as `signIn()` with `connect_ticket` added to the login URL (share one private implementation; `signIn()` behaviour unchanged). `AuthError` gains `connectUnavailable` and `connectRefused(ConnectRefusal)` where `enum ConnectRefusal: String { case ownedByConfirmedAccount = "owned_by_confirmed_account", signedInAccountNotEmpty = "signed_in_account_not_empty", resolvedAccountInactive = "resolved_account_inactive", noEnergyProducts = "no_energy_products", identityConflict = "identity_conflict" }`.
- Produces: `PWUsageAppModel.connectTesla() async` — gets a ticket, runs `connectTesla(ticket:)`, then `refreshGate()` and `reloadSitesAfterSignIn()`; a refusal keeps the session and shows the copy mirroring the web connect notice (builder copies the wording from `src/app/account/page.tsx`'s notice, without the masked email); `connectUnavailable` → "Something changed while connecting. Try again."; cancel → no message. With the switch on, `reconnectTesla()` uses this path instead of `signIn()`.
- `ConnectTeslaView`: title "Connect Tesla" or "Reconnect Tesla" by gate; body "Grid Squirrel reads your Powerwall data from Tesla." (connect) or "Grid Squirrel lost access to your Tesla account. Reconnect to continue." (reconnect); one button with the same label as the title.

- [ ] **Step 1: Failing tests:** `testConnectURLCarriesTheTicket`, `testSignInURLHasNoTicket`, `testConnectRefusedCallbackMapsTheReason`, `testConnectUnavailableCallbackMaps`, app model `testRefusalKeepsTheSession`, `testReconnectUsesTheTicketWhenAccountsAreOn`.
- [ ] **Step 2: Run** quick tests — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** tests and lint — PASS/zero.
- [ ] **Step 5: Commit** `feat(ios): connect Tesla to the signed-in account`.

### Task 11: Settings account link, docs and operator steps

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Settings/SettingsView.swift` (an "Account" row, accounts on only, opening `<apiOrigin>/account` with `UIApplication.shared.open`)
- Modify: `Authentication.md` (iOS section complete), `cmd/ios-app/README.md` or the auth folder README, `TODO.md` (follow-ups: app-to-web session handoff if `/account` sign-in annoys; Release host flip and `releasedAPIOriginHosts` at launch; minimum app version at launch; universal links not planned)

- [ ] **Step 1: Failing test:** `testAccountRowOnlyWhenAccountsAreOn` (settings presentation or model, whichever owns row visibility today).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** full iOS verify and full web verify — PASS.
- [ ] **Step 5: Operator steps (not code), done by the session with the user's OK:** add `/.well-known/apple-app-site-association` to the `gridsquirrel.app` Cloudflare pass-through rule; confirm `https://beta.gridsquirrel.app/.well-known/apple-app-site-association` and `https://gridsquirrel.app/.well-known/apple-app-site-association` return the JSON; ensure the App ID has the Associated Domains capability (automatic signing usually adds it).
- [ ] **Step 6: Commit** `feat(ios): account link in Settings; docs for iOS accounts`.

### Device verification (after Task 11, with the user)

On a Debug build against `beta.gridsquirrel.app`: email + code with Mail autofill offered; passkey created in the app works in Safari on beta and vice versa; a passkey saved in 1Password works; confirm email; Tesla connect lands on the same account (logs: `accounts.provider-connect.result` with `account == resolvedAccount`, or `folded`); widgets update after sign-in; on a Mac, the Tesla sheet opens over the app window; a Debug build pointed at the sandbox with the switch off shows today's Tesla sign-in. Record results in the PR.
