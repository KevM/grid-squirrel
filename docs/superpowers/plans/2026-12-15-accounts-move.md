# Accounts step 2, piece 4b (domain move, carry-over, TRMNL email pause) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A config-only switch (`LEGACY_APP_URL`) that moves the web app to a new host, carries signed-in sessions from the old host to the new one, and keeps installed clients (iOS, TRMNL, AI apps) working on the old host. It is switched on for beta only. Also: TRMNL screens of unconfirmed installers show a "Confirm your email" QR code, and the `/no-sites` OAuth dead end is fixed.

**Architecture:**
- A pure decision module (`domain-move.ts`) owns the config parse and the old-host routing table. `src/proxy.ts` only applies its decision.
- Carry-over is three GET route handlers under `/carry-over/*`, backed by a single-use `SessionCarryover` table. A nonce cookie on the new host binds each code to the browser that started it.
- MCP/OAuth accept the legacy resource while the move is on.
- The TRMNL pause reads the installer's email state in the existing installation query.

**Tech Stack:** Next.js 16 App Router (`cmd/next-app`), TypeScript (no `any`), `pg`, Vitest, PostgreSQL tests via `npm run test:compact`.

**Spec:** [`docs/superpowers/specs/2026-12-15-accounts-move-design.md`](../specs/2026-12-15-accounts-move-design.md)

## Global Constraints

- All paths are relative to `cmd/next-app/` unless they start with `docs/`, `.github/` or a root file name.
- `LEGACY_APP_URL` unset (or invalid) means **no move**: every code path behaves exactly as on `main`. Production leaves it unset in this PR.
- Never derive a redirect origin from the request host. Use only the configured canonical origin (`NEXT_PUBLIC_APP_URL`) and legacy origin (`LEGACY_APP_URL`).
- Carry-over failures never return an error page. They always redirect to `next` on the new host, signed out.
- `next` is validated at every hop with `safeCallbackPath` and capped at `MAX_LOGIN_CALLBACK_LENGTH` (3072). Fallback `/`.
- Carry-over code expiry is 60 seconds. The `carryover_nonce` cookie is httpOnly, `SameSite=Lax`, `Secure` (via `isSecureRequest`), `path=/carry-over`, and lasts 120 seconds.
- `/carry-over/finish` responses carry `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. So do `/carry-over/issue` responses.
- Logs carry fingerprints only (`accountFingerprint`). Never log an address, code, nonce or path.
- TRMNL copy is exact: title **"Confirm your email"**, label **"Scan to confirm"**. QR target is `/continue` → `/account`.
- Public repo: tests and docs use `example.com` hosts and placeholder ids, except for the real beta hosts `beta.gridsquirrel.app` and `pwusagebeta.fm.rodeo`.
- Every commit uses `git -C <worktree> -c commit.gpgsign=false commit` and ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Full verification before the last commit: `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build`. Zero warnings.

## Review Focus

1. **`LEGACY_APP_URL` equals `NEXT_PUBLIC_APP_URL`, or `NEXT_PUBLIC_APP_URL` is missing.** Expect no move rather than a redirect loop. Pinned in Task 1 (`legacyAppOrigin` returns null).
2. **`/carry-over/issue` on the old host.** If the proxy redirected it like any other page, carry-over would loop forever. Expect it to be served. Pinned in Task 2.
3. **Old-host RSC/prefetch/POST requests made from a page loaded before the switch.** Expect them served as today, not redirected (a redirect breaks the client router). Pinned in Task 2.
4. **An AI app refreshing a token minted before the switch, with or without a `resource` parameter.** Expect it to keep working. Pinned in Task 5.
5. **A TRMNL install whose `installed_by_user_id` is null and whose site owner row is gone.** Expect the normal screen, not the QR and not an error. Pinned in Task 6.

---

### Task 1: Move configuration and Tesla login origin by consent app

**Files:**
- Create: `src/lib/domain-move.ts`, `src/lib/domain-move.test.ts`
- Modify: `src/lib/tesla-login-attempt.ts` (`PRODUCTION_ORIGIN`, `productionLoginRedirect` lines ~80-84, `teslaLoginBaseUrl` lines ~92-95), `src/lib/tesla-login-attempt.test.ts`

**Interfaces:**
- Produces:
  - `canonicalAppOrigin(): string | null`. This is the origin of `NEXT_PUBLIC_APP_URL`. It is null when the value is unset, invalid, carries credentials, or is non-https while `NODE_ENV === 'production'`. Same rules as `accountEmailOrigin`, minus the request fallback.
  - `legacyAppOrigin(): string | null`. This is the origin of `LEGACY_APP_URL`, parsed with the same rules. It is null when unset, when `canonicalAppOrigin()` is null, or when the two origins are equal.
  - `domainMoveActive(): boolean`, equivalent to `legacyAppOrigin() !== null`.
  - `isLegacyHostRequest(request: NextRequest): boolean`. True when the move is active and `request.nextUrl.host === new URL(legacyAppOrigin()).host`.
  - `TESLA_LOGIN_ORIGINS: Record<TeslaAppId, string>`, with `{'tesla:pwusage': 'https://pwusage.fm.rodeo', 'tesla:gridsquirrel': 'https://gridsquirrel.app'}`. It lives in `tesla-login-attempt.ts`.
  - `teslaLoginBaseUrl(configuredUrl: string): string`. In production it returns `TESLA_LOGIN_ORIGINS[consentTeslaApp()]`; otherwise it returns `configuredUrl`.
  - `productionLoginRedirect(request)`. Same signature as today, but it compares against `TESLA_LOGIN_ORIGINS[consentTeslaApp()]` instead of the constant.

- [ ] **Step 1: Write failing tests** in `domain-move.test.ts`. Stub env with `vi.stubEnv` and call `vi.unstubAllEnvs` in `afterEach`.
  - `legacyAppOrigin` returns `'https://pwusagebeta.fm.rodeo'` for `NEXT_PUBLIC_APP_URL=https://beta.gridsquirrel.app`, `LEGACY_APP_URL=https://pwusagebeta.fm.rodeo/` (trailing path dropped to the origin).
  - It returns null when `LEGACY_APP_URL` is unset, when it is `https://u:p@old.example.com`, when it is `http://old.example.com` with `NODE_ENV=production`, when it is not a URL, when `NEXT_PUBLIC_APP_URL` is unset, and when it equals `NEXT_PUBLIC_APP_URL`.
  - `http://localhost:3001` is accepted when `NODE_ENV=test`.
  - `isLegacyHostRequest(new NextRequest('https://pwusagebeta.fm.rodeo/x'))` is true with the move on. It is false for the new host, and false for every host with the move off.

  In `tesla-login-attempt.test.ts`:
  - With `VERCEL_ENV=production` and `TESLA_CONSENT_APP` unset, `teslaLoginBaseUrl('https://anything.example.com')` returns `'https://pwusage.fm.rodeo'`.
  - With `TESLA_CONSENT_APP=tesla:gridsquirrel`, it returns `'https://gridsquirrel.app'`.
  - With `VERCEL_ENV=preview`, it returns the argument.
  - `productionLoginRedirect` for a request on `https://pwusage.fm.rodeo/login?x=1` with `tesla:gridsquirrel` returns `https://gridsquirrel.app/login?x=1`. With the default app it returns `undefined`.
- [ ] **Step 2: Run** `npx vitest run src/lib/domain-move.test.ts src/lib/tesla-login-attempt.test.ts`. Expected: FAIL (module missing, gridsquirrel cases wrong).
- [ ] **Step 3: Implement** both files per the Interfaces above.
  - Share one internal `parseOrigin(raw: string | undefined): string | null` in `domain-move.ts`.
  - Do not change `accountEmailOrigin`.
  - Keep the comment explaining why the login origin is not read from `NEXT_PUBLIC_APP_URL` in production.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npx vitest run src/app/login src/app/auth/tesla-callback`. Expected: PASS (no behaviour change for the default app).
- [ ] **Step 5: Commit** `feat(accounts): domain move config and Tesla login origin by consent app`.

### Task 2: Old-host routing in the proxy

**Files:**
- Modify: `src/lib/domain-move.ts`, `src/lib/domain-move.test.ts`, `src/proxy.ts`
- Create: `src/proxy.test.ts` (if one exists, extend it)

**Interfaces:**
- Consumes: `legacyAppOrigin`, `canonicalAppOrigin`, `isLegacyHostRequest` (Task 1); `isLoginPrefetch` (`tesla-login-attempt.ts`).
- Produces:
  - `type LegacyHostDecision = { kind: 'serve' } | { kind: 'redirect'; location: URL }`.
  - `legacyHostDecision(request: NextRequest): LegacyHostDecision`.
  - `isPageNavigation(request: NextRequest): boolean`. True when all of the following hold: method is GET or HEAD; `!isLoginPrefetch(request)`; no `rsc` header; and either `sec-fetch-mode === 'navigate'`, or (`sec-fetch-mode` is absent and `accept` includes `text/html`).
  - `CARRY_OVER_START_PATH = '/carry-over/start'`, `CARRY_OVER_ISSUE_PATH = '/carry-over/issue'`, `CARRY_OVER_FINISH_PATH = '/carry-over/finish'`.

Decision table, evaluated in order when `isLegacyHostRequest` is true. When it is false, the result is always `serve`.

| Path / request | Result |
| --- | --- |
| `/api` or `/api/*`, `/.well-known/*`, `/auth/tesla-callback`, `CARRY_OVER_ISSUE_PATH` | serve |
| `/login` (any method that reaches it, GET in practice) | redirect to canonical origin + same path + query |
| `isPageNavigation` and a `site_auth` cookie | redirect to `<canonical>/carry-over/start?next=<encodeURIComponent(path+query)>`. If path+query is unsafe or longer than 3072 characters, use `next=/` |
| `isPageNavigation`, no cookie | redirect to canonical origin + same path + query |
| anything else | serve |

- [ ] **Step 1: Write failing tests** in `domain-move.test.ts`, one `it` per table row, with the move on (beta hosts):
  - `/api/trmnl/markup`, `/.well-known/oauth-protected-resource`, `/auth/tesla-callback?code=x` and `/carry-over/issue?nonce=n&next=%2F` all return `serve`, even with a navigate header and a cookie.
  - `/login?mobile_challenge=abc` returns redirect `https://beta.gridsquirrel.app/login?mobile_challenge=abc`.
  - `GET /history?y=2026` with `sec-fetch-mode: navigate` and cookie `site_auth=t` returns `https://beta.gridsquirrel.app/carry-over/start?next=%2Fhistory%3Fy%3D2026`.
  - The same request without the cookie returns `https://beta.gridsquirrel.app/history?y=2026`.
  - Each of these returns `serve` (Review Focus 3): a POST to `/account`; a GET with `rsc: 1`; a GET with `next-router-prefetch: 1`; a GET with `sec-fetch-mode: cors`.
  - With the move off, every case above returns `serve`.

  In `proxy.test.ts`: with the move on, `proxy(new NextRequest('https://pwusagebeta.fm.rodeo/', {headers: {'sec-fetch-mode': 'navigate'}}))` returns status 307 with `location` on the new host. With the move off, it returns a pass-through (no `location`).
- [ ] **Step 2: Run** `npx vitest run src/lib/domain-move.test.ts src/proxy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `legacyHostDecision` goes in `domain-move.ts`. In `proxy()`, evaluate it first; for `redirect`, return `NextResponse.redirect(location, 307)` with `Cache-Control: no-store`. Everything else in the proxy stays as is.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): send old-host page visits to the new host`.

### Task 3: `SessionCarryover` table and repo

**Files:**
- Create: `db-migrations/<YYYYMMDDHHMMSS>_session_carryover.sql` (timestamp after `20261214220257`), `src/lib/accounts/session-carryover-repo.ts`, `src/lib/accounts/session-carryover-repo.test.ts`, `src/lib/accounts/session-carryover-repo.postgres.test.ts`

**Interfaces:**
- Produces:
  - Table `"SessionCarryover"`. Columns:
    - `code_hash text PRIMARY KEY`
    - `nonce_hash text NOT NULL`
    - `user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE`
    - `session_version integer NOT NULL`
    - `next_path text NOT NULL CHECK (char_length(next_path) <= 3072)`
    - `created_at timestamptz NOT NULL DEFAULT now()`
    - `expires_at timestamptz NOT NULL`
    - `consumed_at timestamptz`

    Plus an index on `expires_at`, and RLS enabled with no policies and no grants to `anon`/`authenticated`. Copy the exact RLS/revoke statements from the EmailChallenge migration (`20261214191107_email_sign_in_challenge.sql`).
  - `hashCarryoverSecret(secret: string): string` (sha256 hex) and `newCarryoverSecret(): string` (32 random bytes, base64url).
  - `createCarryover(input: { userId: string; sessionVersion: number; nonceHash: string; nextPath: string }): Promise<string>`. It prunes rows with `expires_at < now() - interval '1 day'`, inserts the row with `expires_at = now() + interval '60 seconds'`, and returns the raw code.
  - `type CarryoverClaim = { ok: true; userId: string; sessionVersion: number; nonceHash: string; nextPath: string } | { ok: false; reason: 'unknown' | 'used' | 'expired' }`.
  - `claimCarryover(code: string): Promise<CarryoverClaim>`. It runs the spec's single `UPDATE … SET consumed_at = now() WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > now() RETURNING …`. When that updates no row, a follow-up `SELECT consumed_at, expires_at` decides `used` (consumed_at set), `expired` (otherwise present), or `unknown` (absent).

- [ ] **Step 1: Write the failing PostgreSQL test.** Model it on `email-challenge-repo.postgres.test.ts`: a schema `session_carryover_test`, the migration file replayed, and `pg` mocked onto the real pool. Cases:
  - `claims once under two concurrent claims`: `Promise.all` of two `claimCarryover(code)` calls gives exactly one `ok: true` and one `{ok:false, reason:'used'}`.
  - `expired after 60 seconds`: set `expires_at = now() - interval '1 second'` by SQL, then expect `reason:'expired'`.
  - `unknown code` returns `reason:'unknown'`.
  - `cascade`: `DELETE FROM "User"` removes the row.
  - `prunes rows expired over a day on insert`.
  - `stores only hashes`: the raw code appears in no column.
- [ ] **Step 2: Write the failing unit test** `session-carryover-repo.test.ts`. `hashCarryoverSecret('abc')` equals the known sha256 hex; `newCarryoverSecret()` matches `/^[A-Za-z0-9_-]{43}$/`.
- [ ] **Step 3: Run** `npx vitest run src/lib/accounts/session-carryover-repo.test.ts` and `npm run test:compact -- src/lib/accounts/session-carryover-repo.postgres.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the migration and the repo.
- [ ] **Step 5: Run** both commands. Expected: PASS. Also run `npm run test:compact -- src/lib/accounts/account-fold.test.ts`. The migration-replay ownership guard must still pass. `SessionCarryover` is short-lived auth state, not account ownership, so do not add it to `ACCOUNT_OWNERSHIP_COLUMNS`.
- [ ] **Step 6: Commit** `feat(accounts): SessionCarryover table for single-use carry-over codes`.

### Task 4: Carry-over routes

**Files:**
- Create:
  - `src/lib/accounts/carry-over.ts` and `src/lib/accounts/carry-over.test.ts`
  - `src/app/carry-over/start/route.ts` and `route.test.ts`
  - `src/app/carry-over/issue/route.ts` and `route.test.ts`
  - `src/app/carry-over/finish/route.ts` and `route.test.ts`
- Modify:
  - `src/lib/web-session.ts:11`: `SessionMethod` adds `'carry-over'`

**Interfaces:**
- Consumes:
  - `canonicalAppOrigin`, `legacyAppOrigin`, `isLegacyHostRequest` and the `CARRY_OVER_*` paths (Tasks 1–2)
  - `createCarryover`, `claimCarryover`, `hashCarryoverSecret`, `newCarryoverSecret` (Task 3)
  - `getCurrentSession` (`src/lib/auth-checks.ts:128`)
  - `issueWebSession(userId, request, 'carry-over', undefined, { continuingSessionVersion })`
  - `safeCallbackPath`, `MAX_LOGIN_CALLBACK_LENGTH`, `isSecureRequest`, `accountFingerprint`, `logEvent`
- Produces:
  - `CARRYOVER_NONCE_COOKIE = 'carryover_nonce'`
  - `carryoverNext(value: string | null): string`, which returns a safe path ≤ 3072 characters, or `'/'`
  - The three GET handlers. All set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

Behaviour:
- **Move off:** each route redirects to `carryoverNext(next)` relative to the request (no-op), sets no cookie and writes no row.
- **`/carry-over/start`**
  - When the request is on the legacy host, redirect to `<canonical>/carry-over/start?…`. The proxy never sends this, but a hand-typed URL could.
  - When `getCurrentSession()` is non-null, redirect to `<canonical><next>`.
  - Otherwise, set the nonce cookie to a raw `newCarryoverSecret()` and redirect to `<legacy>/carry-over/issue?nonce=<hashCarryoverSecret(raw)>&next=<encoded next>`.
- **`/carry-over/issue`**
  - Only acts when `isLegacyHostRequest(request)` holds and `nonce` matches `/^[a-f0-9]{64}$/`. Otherwise it redirects to `<canonical><next>`.
  - With no session, log `accounts.carryover.rejected {reason:'no_session'}` and redirect to `<canonical><next>`.
  - Otherwise, call `createCarryover`, log `accounts.carryover.issued {account}`, and redirect to `<canonical>/carry-over/finish?code=<code>`.
- **`/carry-over/finish`** (canonical host only; otherwise redirect to `<canonical><next>` with no claim)
  - Call `claimCarryover(code)`. A failed claim logs `rejected {reason}`.
  - Next, compare `hashCarryoverSecret(cookie)` with `nonceHash` using `timingSafeEqual`. A missing or different cookie logs `rejected {reason:'nonce_mismatch'}`.
  - Then `issueWebSession`. A `false` result logs `rejected {reason:'stale_session'}`.
  - On success, log `accounts.carryover.redeemed {account}`.
  - Always clear the nonce cookie, then redirect to `<canonical><carryoverNext(row.nextPath)>`. When there is no claimed row, redirect to `/`.
  - The session cookie must reach the browser on the redirect response. Follow the cookie-setting pattern in `src/app/api/auth/email/verify/route.ts`.

- [ ] **Step 1: Write failing tests.** Mock the repo, `getCurrentSession` and `issueWebSession`, and stub env to the beta hosts.
  - `carry-over.test.ts`: `carryoverNext('/a?b=1')` returns `'/a?b=1'`. `'//evil.example.com'`, `'https://evil.example.com'`, null, and `'/' + 'a'.repeat(3072)` all return `'/'`.
  - `start`:
    - Move off: `GET https://beta.gridsquirrel.app/carry-over/start?next=%2Fx` returns 307 to `/x` with no `Set-Cookie`.
    - Move on, no session: sets `carryover_nonce` (HttpOnly, SameSite=Lax, Max-Age=120) and redirects to `https://pwusagebeta.fm.rodeo/carry-over/issue?nonce=<64 hex>&next=%2Fx`. The `nonce` equals `hashCarryoverSecret(<cookie value>)`.
    - Already signed in: redirects to `https://beta.gridsquirrel.app/x` with no cookie.
  - `issue`:
    - Valid session: `createCarryover` is called with `{userId, sessionVersion, nonceHash, nextPath:'/x'}`, and the response redirects to `https://beta.gridsquirrel.app/carry-over/finish?code=<code>`.
    - No session: redirects to `https://beta.gridsquirrel.app/x`, makes no `createCarryover` call, and logs `no_session`.
    - Bad nonce (`'zz'`), or a request on the new host: no row is created.
    - The response location host never comes from the request `Host` header. Test with a spoofed `x-forwarded-host`.
  - `finish`:
    - Matching cookie: `issueWebSession` is called with `'carry-over'` and `{continuingSessionVersion: 7}`, the response redirects to `https://beta.gridsquirrel.app/x`, clears the nonce cookie, and sets `Referrer-Policy: no-referrer`.
    - Nonce mismatch: no `issueWebSession` call, and `rejected nonce_mismatch`.
    - Claim `used` or `expired`: no session, a redirect to `/`, and `rejected <reason>`.
    - `issueWebSession` returns false: redirect with no session cookie, and `rejected stale_session`.
    - No case returns a status other than 307.
    - No log call's fields contain the code, nonce or path. Assert on the `logEvent` mock arguments.
- [ ] **Step 2: Run** `npx vitest run src/lib/accounts/carry-over.test.ts src/app/carry-over`. Expected: FAIL.
- [ ] **Step 3: Implement** `carry-over.ts`, the three routes and the `SessionMethod` change.
- [ ] **Step 4: Run** the same command plus `npx vitest run src/lib/web-session`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): carry a signed-in session from the old host to the new one`.

### Task 5: MCP and OAuth accept the legacy resource while the move is on

**Files:**
- Modify: `src/lib/oauth/validation.ts:97-116`, `src/app/api/mcp/route.ts:50-55`, `src/app/api/oauth/token/route.ts:31-40,80-90`, `src/app/oauth/authorize/decision/route.ts:47-48`, `src/lib/oauth/oauth-repo.ts` (`rotateRefreshToken` ~line 404, `authenticateGrantToken` ~line 483), with matching tests beside each

**Interfaces:**
- Consumes: `legacyAppOrigin` (Task 1).
- Produces:
  - `acceptedMcpResources(origin: string): string[]`, which returns `[expectedMcpResource(origin)]` plus `mcpServerUrl(legacyAppOrigin())` when the move is on.
  - `resolveMcpResource(raw, origin)`. It keeps today's signature. A missing value returns the canonical resource; a value equal (after URL normalisation) to any accepted resource returns that resource; anything else returns null.
  - `authenticateGrantToken(authorization, expected: { kind; resource: string | readonly string[] })`. An array matches with `g.resource = ANY($2::text[])`.
  - `rotateRefreshToken({ refreshToken, clientId, resources: readonly string[] })`. It succeeds when `resources.includes(grant.resource)`. The token route passes `[resolved]` when the client sent `resource`, and `acceptedMcpResources(origin)` when it did not.
- `/api/mcp` passes `acceptedMcpResources(origin)`.

- [ ] **Step 1: Write failing tests.**
  - Validation: with the move on, `resolveMcpResource('https://pwusagebeta.fm.rodeo/api/mcp', 'https://beta.gridsquirrel.app')` returns `'https://pwusagebeta.fm.rodeo/api/mcp'`. With the move off, the same call returns null. A null raw value still returns the canonical resource.
  - Token route (Review Focus 4): with the move on, a refresh with no `resource` calls `rotateRefreshToken` with both resources. A refresh with `resource=<legacy>` calls it with `[legacy]`. With the move off, `resource=<legacy>` returns `invalid_target`.
  - `/api/mcp`: `authenticateGrantToken` receives both resources only when the move is on.
  - oauth-repo unit or PostgreSQL test (follow the existing oauth-repo test file's style): a grant whose stored resource is legacy authenticates when the array includes it, and a refresh succeeds with `resources` containing it.
- [ ] **Step 2: Run** `npx vitest run src/lib/oauth src/app/api/mcp src/app/api/oauth src/app/oauth`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command, plus `npm run test:compact -- src/lib/oauth` if PostgreSQL oauth tests exist. Expected: PASS.
- [ ] **Step 5: Commit** `feat(mcp): keep connected AI apps working across the domain move`.

### Task 6: TRMNL email pause

**Files:**
- Modify:
  - `src/lib/trmnl-installation-repo.ts:30-50` (`findByUuidWithSite`)
  - `src/app/api/trmnl/markup/route.ts`: the uuid branch at ~line 69, and `getQrResponse` at ~line 487
  - the repo's existing tests, and the markup route's test file
- Create: `src/lib/trmnl-installation-repo.postgres.test.ts`, unless a PostgreSQL test for this repo already exists (then extend it)

**Interfaces:**
- Consumes: `accountsSignInEnabled()` (`src/lib/accounts/accounts-flag.ts`), `continueUrl` (`src/app/continue/continue-logic.ts`).
- Produces: `findByUuidWithSite` returns `{ installation; site; installerEmailVerified: boolean | null }`.
  - It is null when neither `installed_by_user_id` nor the site owner resolves to a `User` row.
  - It comes from the single installation query: `SELECT t.*, (u.email_verified_at IS NOT NULL) AS installer_email_verified, (u.id IS NOT NULL) AS installer_found FROM "TrmnlInstallation" t LEFT JOIN "Site" s ON s.id = t.site_id LEFT JOIN "User" u ON u.id = COALESCE(t.installed_by_user_id, s.user_id) WHERE t.uuid = $1`.
  - Strip the two extra columns before `decode`.
  - `findByUuid` is unchanged.

Markup behaviour (uuid mode only, after `verifyTrmnlRequestAuth` passes): when `accountsSignInEnabled()` and `installerEmailVerified === false`, log `trmnl.markup.email-paused {installation: <fingerprint of installation id>}` and return `getQrResponse(request, uuid, siteId, 'Confirm your email', 'Scan to confirm')`, with the QR target being `continueUrl(<base>, '/account')`. Follow how `getQrResponse` builds its existing targets; if it hard-codes a target, add an optional `targetPath` parameter.

- [ ] **Step 1: Write failing tests.**
  - PostgreSQL:
    - The installer has `email_verified_at` set: `true`.
    - The installer has none: `false`.
    - `installed_by_user_id` is null: the site owner decides.
    - Neither the installer nor the owner exists (Review Focus 5): `null`.
    - The installer is verified but the owner is not: `true` (only the installing account decides).
  - Markup route:
    - Switch on, `false`: the response is the QR screen with exact title/label, and its URL contains `/continue?to=%2Faccount`.
    - Switch on, `true` or `null`: the normal screen.
    - Switch off, `false`: the normal screen.
    - `site_id` preview mode: never paused.
    - A bad bearer is refused before any pause check (the order is unchanged).
- [ ] **Step 2: Run** `npx vitest run src/lib/trmnl-installation-repo src/app/api/trmnl/markup` and `npm run test:compact -- src/lib/trmnl-installation-repo.postgres.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both commands. Expected: PASS.
- [ ] **Step 5: Commit** `feat(trmnl): pause screens until the installing account confirms its email`.

### Task 7: `/no-sites` OAuth dead end

**Files:**
- Modify: `src/app/no-sites/page.tsx:55-110`, `src/app/no-sites/page.test.tsx`, `src/app/logout/route.ts`, `src/app/logout/route.test.ts`

**Interfaces:**
- Produces: `POST /logout` accepts an optional form field `next`. When `safeCallbackPath(next)` holds and the field is ≤ 3072 characters, the 303 goes there; otherwise it goes to `/` as today.

Behaviour: when `connectsDifferentAccount && oauthActions`, the OAuth branch renders the signed-in notice instead of the "Try a different Tesla account" link. The notice's sign-out form carries `<input type="hidden" name="next" value={`/sign-in?callback=${encodeURIComponent(callback)}`}>`. The cancel link stays when `cancelHref` exists.

- [ ] **Step 1: Write failing tests.**
  - Page: with accounts on, a signed-in user, and an `/oauth/authorize?…` callback, the page has no "Try a different Tesla account" link, has a sign-out form whose hidden `next` is `/sign-in?callback=%2Foauth%2Fauthorize%3F…`, and keeps the cancel link.
  - With accounts off, or signed out, the page is unchanged.
  - Logout: `next=/sign-in?callback=%2Foauth%2Fauthorize%3Fx%3D1` gives a 303 to that path. `next=//evil.example.com` gives a 303 to `/`.
- [ ] **Step 2: Run** `npx vitest run src/app/no-sites src/app/logout`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `fix(accounts): offer sign-out on the /no-sites OAuth branch`.

### Task 8: CI aliases, docs, full verification

**Files:**
- Modify:
  - `.github/workflows/ci.yml` (~line 511-525, "Assign beta hostname")
  - `Authentication.md`
  - `DesignDecisions.md`
  - `TODO.md`
  - `cmd/next-app/src/lib/accounts/README.md`

- [ ] **Step 1: CI.** After the existing `pwusagebeta.fm.rodeo` alias, run the same `vercel alias set` command for `beta.gridsquirrel.app`. Append `|| echo "::warning::beta.gridsquirrel.app alias failed (domain not added to Vercel yet?)"` so the PR stays green until the user finishes setup step 2. Validate with `npx --yes actionlint .github/workflows/ci.yml` if available. Otherwise review the YAML by eye.
- [ ] **Step 2: Docs.**
  - `Authentication.md`: a "Domain move and carry-over" section covering:
    - the switch (`LEGACY_APP_URL`)
    - the old-host table
    - the three hops and the nonce cookie
    - the `'carry-over'` method
    - MCP/OAuth accepting both resources
    - the login origin following the consent app
  - `DesignDecisions.md`: two entries:
    - why the carry-over binds a nonce cookie (login CSRF; a stateless code is replayable)
    - why the production login origin follows `TESLA_CONSENT_APP`, not `NEXT_PUBLIC_APP_URL`
  - `TODO.md`:
    - Mark 4a merged (#631).
    - Add 4b's beta setup steps (spec "Beta setup").
    - Add the production launch steps for the move: set `LEGACY_APP_URL`, flip `NEXT_PUBLIC_APP_URL`, `WEBAUTHN_RP_ID` and `TESLA_CONSENT_APP`, alias both hosts, add Axiom monitors.
    - Add the follow-up to remove the legacy MCP resource.
    - Remove the "flipping `TESLA_CONSENT_APP` alone breaks every login" trap if it is now closed.
  - Accounts README: list `session-carryover-repo.ts` and `carry-over.ts`.
- [ ] **Step 3: Full verify:** `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build`. Expected: all pass with zero warnings. Fix any failure, including pre-existing ones.
- [ ] **Step 4: Commit** `docs(accounts): domain move and carry-over; alias beta.gridsquirrel.app`.

## Observability

- `accounts.carryover.issued {account}` is logged on the old host, by `/carry-over/issue`. `accounts.carryover.redeemed {account}` is logged on the new host, by `/carry-over/finish`.
- `accounts.carryover.rejected {reason}` takes one of:
  - `no_session` (from issue)
  - `unknown`, `used`, `expired`, `nonce_mismatch` or `stale_session` (from finish)
- `auth.session.issued {method:'carry-over'}` comes from `issueWebSession`.
- `trmnl.markup.email-paused {installation}` is logged once per paused device poll.
- Fingerprints only. Tests in Tasks 4 and 6 assert that no code, nonce, path or address reaches `logEvent`.
- No Axiom monitor in this PR, because Preview logs don't reach Axiom.
- Operator first check on beta: `vercel --scope team_1yHhOzBsnZsYbDju2b8MqLgB logs --project prj_ELYEiKjkkU9X6Hf39Fcyn1RL7r3d --environment preview -j`. In each request's `logs`, look for `issued` ≈ `redeemed`, and read the `rejected` reasons.
- Piece 6 adds monitors for `nonce_mismatch` spikes and for `issued` without `redeemed`.
