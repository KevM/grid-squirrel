# Accounts piece 4a: gate, Tesla connect and OAuth sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With `ACCOUNTS_SIGN_IN=on`, signed-in web pages require a confirmed email and a working Tesla connection; an email-first account can connect Tesla (attach, fold or refuse); `/oauth/authorize` signs in by email. Switch off = today's behaviour.

**Architecture:** Two new `ReauthReason` values flow through the existing `resolveReauthReason()` / `SignInRequired` gate. `handleTeslaCallback` keeps resolving which account a Tesla login belongs to; a new pure, provider-neutral decision (`decideProviderConnect`) plus a transactional fold (`foldEmptyAccount`) run afterwards in the callback route. Email confirmation reuses the same fold and gains one refusal.

**Tech Stack:** Next.js 16 App Router in `cmd/next-app`, TypeScript, Vitest, `pg`.

**Spec:** `docs/superpowers/specs/2026-12-15-accounts-gate-design.md` (parent: `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md`).

## Global Constraints

- Switch: `accountsSignInEnabled()` from `src/lib/accounts/accounts-flag.ts`, read per call. Every behaviour in this plan is conditional on it; with it off, existing tests must pass unchanged.
- "Working Tesla connection" = `getTeslaConnectionState` + `requiresTeslaReconnect` (DB only). Never a live Tesla call in the gate.
- One account per Tesla login. Do not touch `idx_user_tesla_subject`, the claim pattern, `reconcileAccount` or `mayAdoptAccountByEmail`.
- Logging: `logEvent` only; accounts named with `accountFingerprint(userId)`; never log an address (masked or not), code or token. Event fields go in `data`.
- Copy follows `docs/voice-and-terms.md`. Verbatim strings:
  - refuse, Tesla login owned by a confirmed account: `This Tesla account is already connected to {masked}. Sign in with that email, or have the owner invite you in the Tesla app.`
  - refuse, signed-in account not empty: `Your account is already connected to a different Tesla account.`
  - refuse, Tesla-side account inactive: `This Tesla account's Grid Squirrel account is closed. Contact support to reopen it.`
  - refuse, address is another account's Tesla email: `That email belongs to another Grid Squirrel account. Use a different email, or sign in with this one to use that account.`
- Masked address: first character of the local part, `•••`, `@`, domain. `jane@example.com` → `j•••@example.com`.
- Tests use `@example.com`. No `any`. Files kebab-case. Commit with `git -c commit.gpgsign=false commit`, message ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Unit tests: `npx vitest run <file>` from `cmd/next-app`. PostgreSQL tests (`*.postgres.test.ts`, skipped without a socket): `npm run test:compact`. Before each commit: the task's tests + `npm run typecheck`.

## Review Focus

1. **A Tesla-only session already open when the switch flips on.** Expected: next page load shows "Confirm your email" with the Tesla email pre-filled, not a sign-out; after confirming, the original page loads. (Task 2 test: `email-unconfirmed` screen pre-fills from `tesla_email` via `/account?callback=`.)
2. **The fold racing a second tab** (two callbacks, or a callback and an email confirmation, for the same empty account). Expected: exactly one fold; the loser fails closed and leaves both rows consistent. (Task 4 Postgres test: concurrent `foldEmptyAccount`.)
3. **Connecting a Tesla login that returns zero energy sites from an email-first account.** Expected: still signed in as the email account, sees the no-sites message; no `User` row created. (Task 6 route test.)
4. **A refused connect for a brand-new Tesla login while the signed-in account already has data.** Expected: no `User`, `Site`, `SiteMember` row and no onboarding resume. (Task 5 test on `createAccount: false`.)
5. **The in-page auth overlay seeing the new reasons from `/api/auth/status`.** Expected: overlay says "Confirm your email" / "Connect Tesla", never "Reconnect Tesla", for those states. (Task 2 test on `classifyAuthResponse`.)

---

### Task 1: Gate reasons in `resolveReauthReason`

**Files:**
- Modify: `cmd/next-app/src/lib/reauth-reason.ts`
- Modify: `cmd/next-app/src/lib/reauth.ts`
- Modify: `cmd/next-app/src/lib/user-repo.ts` (add `getGateState`)
- Modify: `cmd/next-app/src/app/account/page.tsx`, `cmd/next-app/src/app/account-delete/page.tsx`, `cmd/next-app/src/app/account/passkey-offer/page.tsx` (pass `requireEmail: false`)
- Test: `cmd/next-app/src/lib/reauth.test.ts`

**Interfaces:**
- Produces: `type ReauthReason = 'signed-out' | 'session-expired' | 'email-unconfirmed' | 'tesla-connect' | 'tesla-reconnect'`
- Produces: `resolveReauthReason(options?: { requireTesla?: boolean; requireEmail?: boolean }): Promise<ReauthReason | null>`
- Produces: `UserRepo.getGateState(userId: string): Promise<(TeslaConnectionState & { has_refresh_token: boolean; email_verified: boolean; has_tesla_subject: boolean }) | null>`, one query extending `getTeslaConnectionState`'s columns with `email_verified_at IS NOT NULL AS email_verified` and `tesla_subject IS NOT NULL AS has_tesla_subject`. Switch on uses this; switch off keeps calling `getTeslaConnectionState` exactly as now.

- [ ] **Step 1: Write failing tests** in `reauth.test.ts` (mock `accountsSignInEnabled` and the repo like the existing tests do):
  - `switch off: an unconfirmed account with a working connection resolves null` (unchanged behaviour)
  - `switch on: no confirmed email resolves 'email-unconfirmed' before any Tesla check`
  - `switch on: requireEmail false skips the email check`
  - `switch on: confirmed email, no tesla_subject and no refresh token resolves 'tesla-connect'`
  - `switch on: confirmed email, tesla_subject set but no refresh token resolves 'tesla-reconnect'`
  - `switch on: requireTesla false with a confirmed email resolves null`
- [ ] **Step 2:** Run `npx vitest run src/lib/reauth.test.ts`; expect the new tests to FAIL.
- [ ] **Step 3:** Implement. Order: signed-out, session-expired, then (switch on, `requireEmail !== false`) email-unconfirmed, then (`requireTesla !== false`) tesla-connect (`!has_tesla_subject && !has_refresh_token`), then tesla-reconnect (existing rule). Add `requireEmail: false` to the three account pages. `SignInRequired`'s `messages` record will fail typecheck until Task 2; add placeholder entries copying the `tesla-reconnect` text so this task compiles (Task 2 replaces them).
- [ ] **Step 4:** Run the test file and `npm run typecheck`; expect PASS.
- [ ] **Step 5:** Commit `feat(accounts): add email-unconfirmed and tesla-connect gate reasons`.

### Task 2: Gate screens, auth status and overlay

**Files:**
- Modify: `cmd/next-app/src/components/auth/SignInRequired.tsx`
- Modify: `cmd/next-app/src/app/api/auth/status/route.ts`
- Modify: `cmd/next-app/src/lib/auth-required-client.ts` (`classifyAuthResponse`)
- Modify: `cmd/next-app/src/app/account/page.tsx` (read `callback` search param, pass to `EmailSignInForm`)
- Modify: `cmd/next-app/src/components/auth/EmailSignInForm.tsx` (send `callback` on `email_change` too)
- Modify: `cmd/next-app/src/app/api/account/email/verify/route.ts` (accept an optional `callback` in the body; answer `next: safeCallbackPath(callback) ?? '/account'`)
- Test: `SignInRequired.test.tsx`, `src/app/api/auth/status/route.test.ts`, `src/lib/auth-required-client.test.ts` (create if absent), `src/app/api/account/email/verify/route.test.ts`

**Interfaces:**
- Consumes: Task 1 `ReauthReason`.
- Produces: `/api/auth/status` responses (switch on): `email-unconfirmed` → 409 `{ code: 'EMAIL_CONFIRMATION_REQUIRED', reason: 'email-unconfirmed' }`; `tesla-connect` → 409 `{ code: 'TESLA_CONNECTION_REQUIRED', reason: 'tesla-connect' }`; `tesla-reconnect` unchanged (body unchanged, plus `reason: 'tesla-reconnect'`).
- Produces: event `auth.gate.shown { reason, path }` logged by `SignInRequired` (path = `callbackPath` without its query string).

- [ ] **Step 1: Write failing tests:**
  - SignInRequired, switch on, `signed-out`: has a link to `/sign-in?callback=…` and **no** `/login` link.
  - SignInRequired, switch off, `signed-out`: still has the `/login` "Sign in with Tesla" link (unchanged).
  - SignInRequired `email-unconfirmed`: heading `Confirm your email`; primary link `/account?callback=<encoded callbackPath>`; sign-out form present.
  - SignInRequired `tesla-connect`: heading `Connect Tesla`; link `/login?callback=<encoded>`; `TeslaConsentNote` present.
  - SignInRequired logs `auth.gate.shown` with `{ reason: 'tesla-connect', path: '/site/abc' }` for `callbackPath='/site/abc?tab=x'`.
  - status route returns the 409 bodies above for each new reason.
  - `classifyAuthResponse` maps 409 `EMAIL_CONFIRMATION_REQUIRED` → `'email-unconfirmed'`, 409 `TESLA_CONNECTION_REQUIRED` with `reason: 'tesla-connect'` → `'tesla-connect'`, and without `reason` → `'tesla-reconnect'` (old shape still works).
  - verify route: a body with `callback: '/site/abc'` answers `{ next: '/site/abc' }`; with `callback: '//evil.example.com'` answers `{ next: '/account' }`.
- [ ] **Step 2:** Run those files; expect FAIL.
- [ ] **Step 3:** Implement. Copy for the new screens (body text): `email-unconfirmed`: `Confirm an email address to keep using Grid Squirrel. We'll send you a code.`; `tesla-connect`: `Connect your Tesla account so Grid Squirrel can see your Powerwall.` The callback travels through the client: `EmailSignInForm` already holds `callback`; for `email_change` it sends it in the verify body, and the verify route validates it with `safeCallbackPath` (the start route needs no change). The overlay (`AuthRequiredProvider`) renders `SignInRequired` for the reason, so no other change.
- [ ] **Step 4:** Run tests + typecheck; PASS.
- [ ] **Step 5:** Commit `feat(accounts): gate screens for email confirmation and Tesla connect`.

### Task 3: Connect decision and masked address

**Files:**
- Create: `cmd/next-app/src/lib/accounts/provider-connect.ts`
- Test: `cmd/next-app/src/lib/accounts/provider-connect.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ConnectAccountSummary {
      id: string;
      isActive: boolean;
      confirmedEmail: string | null; // email when email_verified_at is set
      isEmpty: boolean;              // see Task 4 for the definition
  }
  export type ConnectRefusal = 'owned_by_confirmed_account' | 'signed_in_account_not_empty' | 'resolved_account_inactive';
  export type ConnectDecision =
      | { kind: 'same' }
      | { kind: 'fold'; from: string; into: string }
      | { kind: 'refuse'; reason: ConnectRefusal; maskedEmail?: string };
  export function decideProviderConnect(signedIn: ConnectAccountSummary, resolved: ConnectAccountSummary): ConnectDecision;
  export function maskEmail(address: string): string;
  export function connectRefusalMessage(decision: Extract<ConnectDecision, { kind: 'refuse' }>): string; // verbatim strings from Global Constraints
  ```

- [ ] **Step 1: Write failing tests** (table-driven):
  - same id → `same`
  - resolved inactive → `refuse resolved_account_inactive` (checked before everything except `same`)
  - signed-in not empty, resolved different → `refuse signed_in_account_not_empty`
  - signed-in empty, resolved has confirmed `jane@example.com` → `refuse owned_by_confirmed_account` with `maskedEmail: 'j•••@example.com'`
  - signed-in empty, resolved unclaimed and active → `fold { from: signedIn.id, into: resolved.id }`
  - signed-in account inactive → throws `Error('signed-in account inactive')` (a valid session never belongs to one; fail loudly)
  - `maskEmail('a@example.com')` → `a•••@example.com`; `maskEmail('Jane.Doe@Example.com')` → `J•••@Example.com`
  - `connectRefusalMessage` returns each verbatim string, with `{masked}` substituted.
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement. Pure, no imports beyond types. Rule order: same → resolved inactive → signed-in not empty → resolved has confirmed email → fold.
- [ ] **Step 4:** Run; PASS.
- [ ] **Step 5:** Commit `feat(accounts): provider-neutral connect decision`.

### Task 4: Account summary and fold

**Files:**
- Create: `cmd/next-app/src/lib/accounts/account-fold.ts`
- Test: `cmd/next-app/src/lib/accounts/account-fold.postgres.test.ts`
- Modify: `cmd/next-app/src/lib/accounts/README.md`

**Interfaces:**
- Consumes: `ConnectAccountSummary` (Task 3).
- Produces:
  - `getConnectAccountSummary(userId: string): Promise<ConnectAccountSummary | null>`
  - `foldEmptyAccount(input: { from: string; into: string }): Promise<{ ok: true } | { ok: false; reason: 'not_empty' | 'claimed' | 'inactive' | 'missing' }>`
- **Empty** (SQL, one query): `tesla_subject IS NULL AND (refresh_token IS NULL OR refresh_token = '')` and no row referencing the account in `SiteMember`, `Site.user_id`, `IntegrationCredential`, `OAuthGrant`, `TrmnlInstallation.installed_by_user_id`, `SiteCalendarSubscription.created_by_user_id`, `BatteryHoldActivity`.

- [ ] **Step 1: Write failing Postgres tests** (follow `passkey-repo.postgres.test.ts` setup):
  - `summary reports empty for an email-only account and not empty once it has a SiteMember row`
  - `fold moves email, email_verified_at, webauthn_user_handle and passkeys onto the target and deletes the source`
  - `fold refuses 'not_empty' when the source gained a SiteMember row, and changes nothing`
  - `fold refuses 'claimed' when the target has a confirmed email, and changes nothing`
  - `fold refuses 'inactive' when either account is inactive`
  - `two concurrent folds of the same source: one ok, the other 'missing', and the target holds the email once`
- [ ] **Step 2:** Run `npm run test:compact`; expect the new file to FAIL.
- [ ] **Step 3:** Implement in one transaction: `SELECT … FOR UPDATE` both rows ordered by id (deadlock-safe); re-check emptiness, unclaimed and active under the lock; `UPDATE "User" SET email = NULL, email_verified_at = NULL, webauthn_user_handle = NULL WHERE id = from`; set those three on `into`; `UPDATE "Passkey" SET user_id = into WHERE user_id = from`; `DELETE FROM "User" WHERE id = from`. Log `accounts.fold.failed { stage: reason, account, resolvedAccount }` on refusal. Update the folder README (one line each for the two functions).
- [ ] **Step 4:** Run `npm run test:compact` and typecheck; PASS.
- [ ] **Step 5:** Commit `feat(accounts): fold an empty email account into an unclaimed one`.

### Task 5: `createAccount: false` on `handleTeslaCallback`

**Files:**
- Modify: `cmd/next-app/src/lib/tesla-auth-service.ts` (`TeslaCallbackParams`, `TeslaCallbackResult`, the `accountExists` branch at ~849–868)
- Test: `cmd/next-app/src/lib/tesla-auth-service.test.ts` (existing file; add cases)

**Interfaces:**
- Produces: `TeslaCallbackParams.createAccount?: boolean` (default true); `TeslaCallbackResult` gains `{ status: 'no-account' }`.

- [ ] **Step 1: Write failing tests:**
  - `createAccount false with no existing account returns no-account and calls neither upsertOnTeslaAuth nor getProducts nor ensureSite`
  - `createAccount false with an existing bound account behaves exactly as default (success)`
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement: right after `accountExists` is known and the existing `accountExists && !trustedSubject` check, `if (!accountExists && params.createAccount === false) return { status: 'no-account' };`. Nothing else in the function changes. Make the callback route's status handling exhaustive for the new value (Task 6 handles it; here add a branch that returns the generic failure so typecheck passes).
- [ ] **Step 4:** Run + typecheck; PASS.
- [ ] **Step 5:** Commit `feat(tesla): let a callback refuse to create a new account`.

### Task 6: Wire connect into `/auth/tesla-callback`

**Files:**
- Modify: `cmd/next-app/src/app/auth/tesla-callback/route.ts`
- Modify: `cmd/next-app/src/app/account/page.tsx` (render the connect notice)
- Create: `cmd/next-app/src/lib/accounts/connect-notice-cookie.ts`
- Test: `cmd/next-app/src/app/auth/tesla-callback/route.test.ts`, `cmd/next-app/src/app/account/page.test.tsx`

**Interfaces:**
- Consumes: Task 3 `decideProviderConnect`, `connectRefusalMessage`; Task 4 `getConnectAccountSummary`, `foldEmptyAccount`; Task 5 `createAccount`, `no-account`.
- Produces: cookie `connect_notice` (httpOnly, sameSite lax, path `/`, maxAge 120), value JSON `{ reason: ConnectRefusal | 'no_energy_products', maskedEmail?: string }`; helpers `setConnectNotice(cookieStore, notice)` / `readConnectNotice(cookieStore): ConnectNotice | null` (invalid JSON → null). `/account` shows `connectRefusalMessage` (or the existing no-sites wording for `no_energy_products`) in an alert when present.
- Produces: event `accounts.provider-connect.result { provider: 'tesla', outcome: 'same' | 'folded' | 'refused', reason?, account, resolvedAccount }`.

Flow (web path only, switch on, `getCurrentSession()` returns H; mobile and switch-off paths untouched):
1. Before calling `handleTeslaCallback`: H's summary; pass `createAccount: summary.isEmpty`.
2. `no-account` → set notice `signed_in_account_not_empty`, redirect `/account`. `no-energy-products` → set notice `no_energy_products`, redirect `/account`. H keeps its cookie in both.
3. `success` with L = `result.userId`: decide. `same` → today's success handling, except a zero-site result issues the session instead of deleting it and redirects to the callback (the gate shows no-sites). `fold` → `foldEmptyAccount({ from: H, into: L })`; ok → `issueWebSession(L, request, 'tesla', claims)` and redirect to the callback; not ok → notice with the matching refusal (`claimed` → `owned_by_confirmed_account` without masked email; others → `signed_in_account_not_empty`), redirect `/account`. `refuse` → notice, redirect `/account`, H's cookie untouched.
4. Log the result event for every branch.

- [ ] **Step 1: Write failing route tests** (mock the service and repos like the existing file):
  - `switch on, signed in empty, new Tesla login: folds into the new account and issues a session for it`
  - `switch on, signed in empty, Tesla login owned by a confirmed account: keeps the signed-in cookie, sets the notice with the masked email, redirects to /account`
  - `switch on, signed in not empty: passes createAccount false; no-account sets the notice and keeps the cookie`
  - `switch on, signed in empty, zero sites (no-energy-products): keeps the cookie, notice no_energy_products`
  - `switch on, L = H with zero sites: issues the session (no site_auth delete) and redirects to the callback`
  - `switch off: identical behaviour to today for each of the above inputs` (one representative test asserting `createAccount` is not passed and zero sites still deletes the cookie)
  - `account page shows the refusal message from the notice cookie`
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement per the flow above.
- [ ] **Step 4:** Run + typecheck; PASS.
- [ ] **Step 5:** Commit `feat(accounts): connect Tesla to the signed-in account`.

### Task 7: `/login` and `/no-sites` with the switch on

**Files:**
- Modify: `cmd/next-app/src/app/login/route.ts`
- Modify: `cmd/next-app/src/app/no-sites/page.tsx`
- Test: `cmd/next-app/src/app/login/route.test.ts`, `cmd/next-app/src/app/no-sites/page.test.tsx`

- [ ] **Step 1: Write failing tests:**
  - `/login` switch on, no session, web: redirects to `/sign-in?callback=<same callback>`
  - `/login` switch on, no session, `callback=/account-delete`: proceeds to Tesla (no redirect)
  - `/login` switch on, mobile parameters: proceeds to Tesla
  - `/login` switch on, with a session: proceeds to Tesla (connect/reconnect)
  - `/login` switch off, no session: proceeds to Tesla (unchanged)
  - `/no-sites` switch on, signed in: link text `Connect a different Tesla account` (href `/login`); switch off: `Sign in with another Tesla account`
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement. The session check in `/login` uses `getCurrentUser()`, placed after the prefetch and canonical-redirect checks and before any cookie write.
- [ ] **Step 4:** Run + typecheck; PASS.
- [ ] **Step 5:** Commit `feat(accounts): email-first sign-in when the gate is on`.

### Task 8: Email confirmation refusal and fold

**Files:**
- Modify: `cmd/next-app/src/lib/accounts/account-for-email.ts` (`confirmEmailForAccount`)
- Modify: `cmd/next-app/src/app/api/account/email/verify/route.ts`
- Modify: `cmd/next-app/src/components/auth/copy.ts` (`verifyErrorMessage`)
- Test: `cmd/next-app/src/lib/accounts/account-for-email.postgres.test.ts`, `cmd/next-app/src/components/auth/copy.test.ts`, verify route test

**Interfaces:**
- Consumes: Task 4 `foldEmptyAccount`, `getConnectAccountSummary`.
- Produces: `ConfirmEmailResult` failure reasons `'email_in_use' | 'tesla_email_of_other_account'`.

- [ ] **Step 1: Write failing tests:**
  - `confirming another active unclaimed account's tesla_email is refused with tesla_email_of_other_account and writes nothing`
  - `confirming your own tesla_email succeeds`
  - `confirming an address confirmed by an empty account folds that account in: the session account gets the address and its passkeys, the empty account is gone`
  - `confirming an address confirmed by a non-empty account still returns email_in_use`
  - `copy: tesla_email_of_other_account` → the verbatim string from Global Constraints
- [ ] **Step 2:** Run unit + `npm run test:compact`; FAIL.
- [ ] **Step 3:** Implement. Inside `confirmEmailForAccount`, before the update: (a) if another active account has `LOWER(tesla_email) = LOWER($email)` and `email_verified_at IS NULL`, return the refusal; (b) if another account holds the address confirmed, read its summary; if empty and the session account has no confirmed email, `foldEmptyAccount({ from: other, into: userId })` then continue with the update; otherwise `email_in_use`. The fold applies only with the switch on; switch off keeps today's `email_in_use`. Log `accounts.provider-connect.result` is not used here; log `auth.email.changed` with `folded: true` when a fold happened.
- [ ] **Step 4:** Run + typecheck; PASS.
- [ ] **Step 5:** Commit `feat(accounts): refuse another account's Tesla email; fold an empty holder`.

### Task 9: `/oauth/authorize` sign-in, docs and full verification

**Files:**
- Modify: `cmd/next-app/src/app/oauth/authorize/page.tsx`
- Create: `cmd/next-app/src/app/oauth/authorize/page.test.tsx` (if absent)
- Modify: `Authentication.md`, `DesignDecisions.md`, `TODO.md`, `docs/voice-and-terms.md` (only if a new term appears)

- [ ] **Step 1: Write failing tests:**
  - switch on, signed out: heading `Connect to Grid Squirrel`, card title `Sign in to connect {clientName}`, link `/sign-in?callback=<encoded authorize path>`, no `/login` link
  - switch on, signed in without confirmed email: renders `SignInRequired` reason `email-unconfirmed` with `callbackPath` = the authorize path
  - switch on, signed in with confirmed email and no Tesla: `SignInRequired` reason `tesla-connect`
  - switch off, signed out: unchanged "Continue with Tesla" link
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement: after validation and the `authorizePath` build, with the switch on call `resolveReauthReason()`; `signed-out`/`session-expired` render the email card; other reasons render `SignInRequired`. Switch off: existing code path.
- [ ] **Step 4:** Docs:
  - `Authentication.md`: the gate (reasons and order), connect/fold/refuse, email-first `/login`, OAuth sign-in, confirmation refusal.
  - `DesignDecisions.md`: "One account per Tesla login (temporary)" with the reasons from the spec, and why folds only go into unclaimed accounts.
  - `TODO.md`: under "Own accounts and the domain move", piece 4a PR link placeholder and a new item: "Before adding Enphase/FranklinWH: provider connection table so several accounts can share one provider login; memberships through it."
- [ ] **Step 5:** Full verification from `cmd/next-app`: `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build`. All pass, zero warnings.
- [ ] **Step 6:** Commit `feat(accounts): sign in by email on /oauth/authorize; docs`.

## Manual beta checks (go in the PR body)

With `ACCOUNTS_SIGN_IN=on` on beta: new email account → passkey offer → connect a Tesla login that has no account (folds); a second email account connecting the same Tesla login (refused, masked address); an existing Tesla session confirming an email (pre-filled); confirming another account's Tesla email (refused); MCP client connecting while signed out (email sign-in, then consent). Check `auth.gate.shown` and `accounts.provider-connect.result` in Preview logs carry fingerprints only.
