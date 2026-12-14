# Tesla Two-App Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the server hold Tesla connections from two Tesla developer apps at once (the existing "PWUsage" app and a new "Grid Squirrel" app), refreshing each with the app that issued it and sending new consents to whichever app is configured, so users migrate lazily with no forced reconnect.

**Architecture:** A small registry module names the Tesla apps and reads each one's credentials from its own environment variables. Every `User` row records which app issued its Tesla grant (`connection_client`); refresh, code exchange and ID-token audience checks look up credentials through that value instead of the global client ID. A single environment switch (`TESLA_CONSENT_APP`) picks the app new consents use; it stays on the old app in production until the domain move. The Tesla public-key file becomes a route that answers per host.

**Tech Stack:** Next.js App Router (TypeScript), `pg` against Supabase Postgres, Vitest (unit + `*.postgres.test.ts` against a local socket via `npm run test:compact`).

**Spec:** `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md` (section "Tesla: two apps, lazy migration", "Public-key route by host", "Step 0", piece 1). This is plan 1 of 6; plans for email, accounts, the gate, iOS and launch follow, one per piece.

## Global Constraints

- All app code is under `cmd/next-app`; run commands from there.
- Credentials are read with `requireEnv` (`src/lib/env.ts`); never default a missing client ID or secret to a placeholder.
- Existing env names stay valid for the old app: `PUBLIC_TESLA_OAUTH_CLIENT_ID`, `TESLA_OAUTH_SECRET`. New app: `TESLA_GRIDSQUIRREL_CLIENT_ID`, `TESLA_GRIDSQUIRREL_SECRET`.
- App ids are generic strings so other data sources could use the column later: `tesla:pwusage`, `tesla:gridsquirrel`.
- Production keeps `TESLA_CONSENT_APP` unset (= `tesla:pwusage`) until the launch plan flips it.
- Tesla tokens are read and written only through the repos (`UserRepo`, `TeslaTokenRepo`), never raw SQL elsewhere (`Authentication.md`).
- New migrations are created with `npx tsx scripts/create-migration.ts <name>` into `db-migrations/`.
- Commits: conventional messages, `git -c commit.gpgsign=false commit`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Before finishing each task: `npm run typecheck`, `npm run lint`, and `npx vitest --run` for the touched test files must pass with no new warnings.
- Public repo: no personal details, real site ids or beta hostnames in committed files.

## Review Focus

1. **A login that started before the deploy** (attempt cookie with no `teslaApp`) must finish against `tesla:pwusage`, not fail. → Task 4 test `legacy attempt without teslaApp exchanges with the pwusage app`.
2. **Reconnecting an existing old-app user through the new app** must move the row to `tesla:gridsquirrel` (both on insert and on the `ON CONFLICT` update), or their next refresh uses the wrong secret and Tesla answers `invalid_client`. → Task 2 test `upsert moves an existing row to the login's app`.
3. **New app configured as consent app but its env vars missing** must fail the login cleanly before any cookie or Tesla call (today's "Server misconfigured" path), not throw a 500 mid-callback. → Task 4 test `login fails cleanly when the consent app has no credentials`.
4. **An unknown `connection_client` value in the DB** (typo, future provider) must surface as a configuration refusal (`TeslaRefreshError('not_dispatched')`), never fall back to the old app's secret. → Task 1 test `unknown app id is rejected`, Task 3 test `refresh with an unknown connection_client is not dispatched`.
5. **Public-key request on an unexpected host** (preview, beta, IP) must return 404, not the production key. → Task 5 test `unknown host gets 404`.

---

### Task 1: Tesla app registry

**Files:**
- Create: `src/lib/tesla-apps.ts`
- Test: `src/lib/tesla-apps.test.ts`

**Interfaces:**
- Produces:
  - `export type TeslaAppId = 'tesla:pwusage' | 'tesla:gridsquirrel'`
  - `export const LEGACY_TESLA_APP: TeslaAppId = 'tesla:pwusage'`
  - `export function parseTeslaAppId(value: unknown): TeslaAppId | undefined`
  - `export function teslaAppCredentials(app: TeslaAppId): { clientId: string; clientSecret: string }` — throws (via `requireEnv`) when either variable is missing.
  - `export function teslaAppClientId(app: TeslaAppId): string | undefined` — trimmed client id or undefined; for audience checks and pre-flight guards that must not throw.
  - `export function consentTeslaApp(): TeslaAppId` — `TESLA_CONSENT_APP` parsed; unset → `LEGACY_TESLA_APP`; set but unrecognised → throws `Error('Unknown TESLA_CONSENT_APP: <value>')`.

- [ ] **Step 1: Write the failing tests** in `src/lib/tesla-apps.test.ts` using `vi.stubEnv`:
  - `maps tesla:pwusage to the existing env names` — with `PUBLIC_TESLA_OAUTH_CLIENT_ID=' old-id '` and `TESLA_OAUTH_SECRET='old-secret'`, `teslaAppCredentials('tesla:pwusage')` equals `{ clientId: 'old-id', clientSecret: 'old-secret' }`.
  - `maps tesla:gridsquirrel to its own env names` — `TESLA_GRIDSQUIRREL_CLIENT_ID='new-id'`, `TESLA_GRIDSQUIRREL_SECRET='new-secret'` → those values.
  - `missing secret throws by name` — `TESLA_GRIDSQUIRREL_SECRET` unset → throws `/TESLA_GRIDSQUIRREL_SECRET/`.
  - `unknown app id is rejected` — `parseTeslaAppId('tesla:other')`, `parseTeslaAppId(null)`, `parseTeslaAppId('')` all `undefined`.
  - `consent app defaults to pwusage` — `TESLA_CONSENT_APP` unset → `'tesla:pwusage'`.
  - `consent app honours the switch` — `'tesla:gridsquirrel'` → `'tesla:gridsquirrel'`.
  - `unknown consent app throws` — `'gridsquirrel'` → throws `/Unknown TESLA_CONSENT_APP/`.

- [ ] **Step 2: Run** `npx vitest --run src/lib/tesla-apps.test.ts` — expect FAIL (module not found).

- [ ] **Step 3: Implement** `src/lib/tesla-apps.ts` with a `const APPS: Record<TeslaAppId, { clientIdEnv: string; secretEnv: string }>` table and the functions above. No memoization (same reasoning as `requireEnv`).

- [ ] **Step 4: Run** the test file — expect PASS. Run `npm run typecheck`.

- [ ] **Step 5: Commit** — `feat(tesla): add registry for the Tesla developer apps`.

---

### Task 2: Record the issuing app on each account

**Files:**
- Create: `db-migrations/<timestamp>_user_connection_client.sql`
- Modify: `src/lib/user-repo.ts` (`upsertOnTeslaAuth`, and the row type it returns via `getTokens`/`getTokensForSiteMember` if they select explicit columns)
- Modify: `src/lib/db-types.ts` (`User.connection_client`)
- Test: `src/lib/user-connection-client.postgres.test.ts`

**Interfaces:**
- Consumes: `TeslaAppId`, `LEGACY_TESLA_APP` (Task 1).
- Produces:
  - Column `"User".connection_client text NOT NULL DEFAULT 'tesla:pwusage'` with `CHECK (connection_client IN ('tesla:pwusage','tesla:gridsquirrel'))`.
  - `upsertOnTeslaAuth(params: { …existing…; connectionClient: TeslaAppId })` — required parameter; written on INSERT and on the `ON CONFLICT … DO UPDATE` (a successful login always moves the row to the login's app). The subject-binding `WHERE` stays exactly as it is.

- [ ] **Step 1: Write the failing postgres test** (pattern: `tesla-account-refresh.postgres.test.ts`, `describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)`, apply the existing User-table migrations it already loads plus the new one):
  - `existing rows default to tesla:pwusage` — a row inserted without the column reads back `connection_client = 'tesla:pwusage'`.
  - `new account records the login's app` — `upsertOnTeslaAuth({ …, teslaSubject: 'sub-1', connectionClient: 'tesla:gridsquirrel' })` → column `'tesla:gridsquirrel'`.
  - `upsert moves an existing row to the login's app` — seed a `tesla:pwusage` row bound to `sub-1`, upsert with the same subject and `connectionClient: 'tesla:gridsquirrel'` → `'tesla:gridsquirrel'` and result `'saved'`.
  - `subject conflict leaves the app unchanged` — seed bound to `sub-1` on `tesla:pwusage`, upsert with `sub-2` on `tesla:gridsquirrel` → result `'subject-conflict'`, column still `'tesla:pwusage'`.
  - `the check constraint rejects unknown apps` — direct `UPDATE … SET connection_client = 'tesla:other'` rejects with SQLSTATE `23514`.

- [ ] **Step 2: Run** `npm run test:compact -- src/lib/user-connection-client.postgres.test.ts` — expect FAIL.

- [ ] **Step 3: Create the migration** with `scripts/create-migration.ts user_connection_client`: `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS connection_client text NOT NULL DEFAULT 'tesla:pwusage'` plus the named check constraint. Add the param to `upsertOnTeslaAuth` and the column to both the INSERT list and the UPDATE set. Update every existing caller of `upsertOnTeslaAuth` in tests to pass `connectionClient: 'tesla:pwusage'` (production caller is wired in Task 4; pass `LEGACY_TESLA_APP` there for now so this task compiles).

- [ ] **Step 4: Run** the postgres test, `npx vitest --run src/lib/user-repo src/lib/tesla-auth-service.test.ts`, `npm run typecheck` — expect PASS.

- [ ] **Step 5: Check** `scripts/sanitize-dev-copy.sql` and `docs/dev-database-copy.md`: the column is not a secret, so no scrub rule; note nothing changes there. Commit — `feat(db): record which Tesla app issued each connection`.

---

### Task 3: Refresh with the issuing app's credentials

**Files:**
- Modify: `src/lib/tesla-auth.ts` (`refreshAccessToken`)
- Modify: `src/lib/tesla-token-repo.ts` (claim `RETURNING`, `AccountCredentials`/`decryptCredentials`, `refreshClaimedUser`)
- Modify: `src/lib/tesla-client.ts` (remove the static refresh fallback at `TeslaClient.refreshAccessToken` and its use in the 401 loop)
- Test: `src/lib/tesla-auth.test.ts` (create if absent), `src/lib/tesla-account-refresh.postgres.test.ts`, `src/lib/tesla-client.test.ts`

**Interfaces:**
- Consumes: `teslaAppCredentials`, `parseTeslaAppId`, `TeslaAppId` (Task 1); `connection_client` column (Task 2).
- Produces: `refreshAccessToken(refreshToken: string, app: TeslaAppId, context?: RefreshExchangeContext): Promise<RefreshedTokens>` — missing credentials or an unknown app → `TeslaRefreshError('not_dispatched', …)` before any request (same as today's missing-env path).

- [ ] **Step 1: Write the failing tests:**
  - `tesla-auth.test.ts` › `refresh posts the gridsquirrel client id and secret` — stub both apps' env, mock the token endpoint (`postToTeslaTokenEndpoint` as the existing tests do), call `refreshAccessToken('rt', 'tesla:gridsquirrel')`, assert the posted body has `client_id: 'new-id'`, `client_secret: 'new-secret'`.
  - `tesla-auth.test.ts` › `refresh for an app with no credentials is not dispatched` — new-app env unset → rejects with `TeslaRefreshError` whose `outcome` is `'not_dispatched'`, and the endpoint mock was never called.
  - `tesla-account-refresh.postgres.test.ts` › `refresh uses the row's connection_client` — seed a row with `connection_client = 'tesla:gridsquirrel'`; the mocked `exchange` (already mocked at file top) is called with `('…refresh…', 'tesla:gridsquirrel', expect.anything())`.
  - `tesla-account-refresh.postgres.test.ts` › `refresh with an unknown connection_client is not dispatched` — drop the check constraint in the test schema, set `'tesla:other'`, expect `TeslaRefreshError` `not_dispatched`, `exchange` not called, row stays `ready` (not `reconnect_required`).
  - `tesla-client.test.ts` › `a client without a refresh handler does not refresh on 401` — construct `TeslaClient` with `refreshToken` but no `tokenRefreshHandler`, endpoint returns 401 → rejects with the existing `TeslaAuthError`, and no token endpoint call happens.

- [ ] **Step 2: Run** those files (`npx vitest --run …`, `npm run test:compact -- src/lib/tesla-account-refresh.postgres.test.ts`) — expect FAIL.

- [ ] **Step 3: Implement.** In `tesla-token-repo.ts` add `connection_client` to the claim's `RETURNING` list and carry it through `decryptCredentials` into `refreshClaimedUser`, parse it with `parseTeslaAppId`, and pass it to `refreshAccessToken`; an unparseable value throws `TeslaRefreshError('not_dispatched')` inside the existing `try` so the current backoff handling applies. In `tesla-client.ts`, delete `static refreshAccessToken` and treat "no handler" like "no refresh token" in the 401 branch (no caller relies on it: the only handler-less construction, `/api/trmnl/manage`, passes no refresh token).

- [ ] **Step 4: Run** the tests above plus `npx vitest --run src/lib/tesla-client src/lib/tesla-token-repo src/lib/site-service.test.ts`, `npm run typecheck`, `npm run lint` — expect PASS.

- [ ] **Step 5: Commit** — `feat(tesla): refresh each connection with the app that issued it`.

---

### Task 4: Send new consents through the configured app

**Files:**
- Modify: `src/lib/tesla-login-attempt.ts` (`TeslaLoginAttempt.teslaApp`, `readLoginAttempt`)
- Modify: `src/app/login/route.ts` (client id guard, authorize URL, attempt cookie)
- Modify: `src/app/auth/tesla-callback/route.ts` (credential guard reads the attempt's app)
- Modify: `src/lib/tesla-auth-service.ts` (code exchange credentials, `expectedTokenAudience`, `upsertOnTeslaAuth` call)
- Test: `src/lib/tesla-login-attempt.test.ts`, `src/app/login/route.test.ts`, `src/lib/tesla-auth-service.test.ts`, `src/app/auth/tesla-callback/route.test.ts` (whichever exist; extend them)

**Interfaces:**
- Consumes: `consentTeslaApp`, `teslaAppCredentials`, `teslaAppClientId`, `parseTeslaAppId`, `LEGACY_TESLA_APP` (Task 1); `upsertOnTeslaAuth({ connectionClient })` (Task 2).
- Produces: `TeslaLoginAttempt.teslaApp?: TeslaAppId` — written by `/login` for every new attempt; `readLoginAttempt` drops an unrecognised value to `undefined`; readers treat `undefined` as `LEGACY_TESLA_APP`. `handleTeslaCallback` takes the app from the attempt and uses it for the exchange, the ID-token audience and `connectionClient`.

- [ ] **Step 1: Write the failing tests:**
  - `login route` › `authorize URL uses the consent app's client id` — `TESLA_CONSENT_APP='tesla:gridsquirrel'`, both apps configured → redirect `client_id=new-id`, attempt cookie JSON has `teslaApp: 'tesla:gridsquirrel'`.
  - `login route` › `login fails cleanly when the consent app has no credentials` — consent app gridsquirrel, its client id unset → 500 `Server misconfigured` (web) / `login_unavailable` (mobile), and no `Set-Cookie`.
  - `tesla-auth-service` › `exchange and audience use the attempt's app` — attempt with `teslaApp: 'tesla:gridsquirrel'`: posted `client_id`/`client_secret` are the new app's, an ID token with `aud: 'new-id'` verifies, one with `aud: 'old-id'` fails as `invalid-id-token`, and `upsertOnTeslaAuth` receives `connectionClient: 'tesla:gridsquirrel'`.
  - `tesla-auth-service` › `legacy attempt without teslaApp exchanges with the pwusage app` — attempt JSON without the field → old app's credentials and `connectionClient: 'tesla:pwusage'`.
  - `tesla-login-attempt` › `unknown teslaApp in the cookie reads as undefined` — cookie with `teslaApp: 'x'` parses with `teslaApp` undefined (the rest still valid).

- [ ] **Step 2: Run** the touched test files — expect FAIL.

- [ ] **Step 3: Implement.** `/login` resolves `consentTeslaApp()` once (catch its throw into the existing misconfigured response), uses `teslaAppClientId(app)` for the guard and authorize URL, stores `teslaApp` in the attempt. The callback route's env guard checks `teslaAppClientId` plus the secret for the attempt's app instead of the two global names. In `tesla-auth-service.ts`, replace both `requireEnv('PUBLIC_TESLA_OAUTH_CLIENT_ID'/'TESLA_OAUTH_SECRET')` reads with `teslaAppCredentials(app)`, and make `expectedTokenAudience(app)` return `teslaAppClientId(app)`. Pass the app through whatever parameter object `handleTeslaCallback` already takes for the attempt (do not read the cookie twice).

- [ ] **Step 4: Run** the touched tests, the full `npx vitest --run src/lib/tesla-auth-service.test.ts src/app/login src/app/auth`, `npm run typecheck`, `npm run lint` — expect PASS.

- [ ] **Step 5: Commit** — `feat(tesla): send new consents through the configured Tesla app`.

---

### Task 5: Public key served per host

**Files:**
- Delete: `public/.well-known/appspecific/com.tesla.3p.public-key.pem`
- Create: `src/lib/tesla-public-keys/pwusage.pem` (moved content of the deleted file, byte-identical)
- Create: `src/lib/tesla-public-keys.ts`
- Create: `src/app/.well-known/appspecific/com.tesla.3p.public-key.pem/route.ts`
- Test: `src/lib/tesla-public-keys.test.ts`, `src/app/.well-known/appspecific/com.tesla.3p.public-key.pem/route.test.ts`

**Interfaces:**
- Consumes: `TeslaAppId` (Task 1).
- Produces:
  - `export function teslaAppForHost(host: string | null): TeslaAppId | undefined` — `pwusage.fm.rodeo` → `tesla:pwusage`; `gridsquirrel.app` → `tesla:gridsquirrel`; case-insensitive, port stripped; anything else → `undefined`.
  - `export function teslaPublicKeyPem(app: TeslaAppId): string | undefined` — reads the committed PEM for that app (gridsquirrel's file does not exist until Task 6 → `undefined`).
  - `GET` handler: 200 `application/x-pem-file` with the PEM and `Cache-Control: public, max-age=3600`; 404 when the host is unknown or the app has no key.

- [ ] **Step 1: Write the failing tests:**
  - `pwusage host gets the pwusage key` — request with `Host: pwusage.fm.rodeo` → 200, body equals the committed `pwusage.pem`, content type `application/x-pem-file`.
  - `host matching ignores case and port` — `PWUSAGE.FM.RODEO:443` → same key.
  - `gridsquirrel host without a committed key gets 404`.
  - `unknown host gets 404` — `Host: example.vercel.app`, and a missing Host header → 404.
  - `pwusage.pem is unchanged` — the moved file's SHA-256 equals the original (compute from `git show HEAD:cmd/next-app/public/.well-known/appspecific/com.tesla.3p.public-key.pem` once and hard-code the digest in the test).

- [ ] **Step 2: Run** — expect FAIL.

- [ ] **Step 3: Implement.** Read PEMs with `fs.readFileSync(new URL('./tesla-public-keys/<name>.pem', import.meta.url))` or import them as raw strings, whichever the build already supports (check `next.config` for a raw loader first; prefer a `.ts` file exporting the PEM string if neither works, to keep it in the bundle). Use the `Host` header (`request.headers.get('host')`), not `x-forwarded-host`.

- [ ] **Step 4: Run** tests, `npm run build` (confirms the route wins now that the static file is gone), then `npm run start` locally and `curl -s -H 'Host: pwusage.fm.rodeo' localhost:3000/.well-known/appspecific/com.tesla.3p.public-key.pem | diff - src/lib/tesla-public-keys/pwusage.pem` → no output.

- [ ] **Step 5: Commit** — `feat(tesla): serve each Tesla app's public key on its own domain`.

---

### Task 6: Partner registration per app, docs, and the step 0 check

**Files:**
- Modify: `scripts/register-tesla-partner.ts` (`--app tesla:pwusage|tesla:gridsquirrel`, default `tesla:pwusage`, credentials via `teslaAppCredentials`)
- Create: `src/lib/tesla-public-keys/gridsquirrel.pem` (only once the user has generated the key pair; see Step 3)
- Create: `scripts/compare-tesla-identity.ts`
- Modify: `Authentication.md` ("Regional partner registration", "Token endpoint hosts", new "Two Tesla apps" subsection), `DesignDecisions.md` (new section "Two Tesla apps, lazy migration"), `cmd/next-app/README.md` env list, `TODO.md` (old app retirement), the folder README for `scripts/` if one exists

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces: `npx tsx scripts/compare-tesla-identity.ts <old-id-token-file> <new-id-token-file>` — decodes (no verification needed; both tokens come from the operator's own fresh logins) and prints `sub equal: yes|no`, `email equal: yes|no`, never the values themselves.

- [ ] **Step 1: Write the failing test** `scripts/compare-tesla-identity.test.ts` › `reports equality without printing values` — two unsigned JWT fixtures with equal `sub`, different `email` → output contains `sub equal: yes` and `email equal: no` and contains neither fixture's `sub` nor email.

- [ ] **Step 2: Implement** the script and the `--app` flag (update the script's header comment: the old env names `TESLA_CLIENT_ID`/`TESLA_CLIENT_SECRET` are replaced by the registry's names; say so in the comment). Run the test → PASS.

- [ ] **Step 3: Hand off to the user (manual, blocks nothing else in this plan):** create the Grid Squirrel app on developer.tesla.com with the same scopes as today (`openid email offline_access user_data energy_device_data energy_cmds`), allowed origin `https://gridsquirrel.app` and a beta/preview origin for testing, redirect URIs `<origin>/auth/tesla-callback`; generate an EC P-256 key pair (`openssl ecparam -name prime256v1 -genkey -noout -out private.pem && openssl ec -in private.pem -pubout -out gridsquirrel.pem`), keep the private key in 1Password (no code uses it today), commit `gridsquirrel.pem`; set `TESLA_GRIDSQUIRREL_CLIENT_ID`/`_SECRET` on Vercel (all environments) and `TESLA_CONSENT_APP=tesla:gridsquirrel` on beta only.

- [ ] **Step 4: Step 0 check (manual, after Step 3):** on beta, sign in with one test Tesla account; save its ID token (from a debug log line added temporarily, or Tesla's token response in a local run) for each app — first with `TESLA_CONSENT_APP` unset, then set — and run `compare-tesla-identity.ts`. Also compare the energy site ids the two logins import (`SiteMember` rows for that user, ids only, not committed). Record the result (yes/no for `sub`, yes/no for site ids) in `DesignDecisions.md` "Two Tesla apps, lazy migration". If `sub` differs, add a TODO entry that the accounts plan must match by email plus sites.

- [ ] **Step 5: Partner registration** for the new app once gridsquirrel.app serves the key (launch plan): `npx tsx scripts/register-tesla-partner.ts --app tesla:gridsquirrel --region na --domain gridsquirrel.app`, then `--region eu`. Document this as a launch step in `Authentication.md`; do not run it in this plan.

- [ ] **Step 6: Write the docs** listed above: per-account `connection_client`, refresh by issuing app, `TESLA_CONSENT_APP`, the host-keyed public key, and why (one-and-done reconnect; retiring an app never touches the other). Run `npm run lint`, `npm run typecheck`, `npx vitest --run` (full suite) → PASS.

- [ ] **Step 7: Commit** — `docs(tesla): document two Tesla apps and add the identity comparison script`. Open a draft PR for the branch.
