# Accounts: emailed sign-in, passkeys and email change (piece 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People can sign in with an emailed link or 6-digit code, or with a passkey. Signed-in people can confirm or change their email and manage passkeys. Sessions last up to 90 days. Confirmed emails sync daily to a Resend segment. Everything user-facing ships switched off in production (`ACCOUNTS_SIGN_IN` unset) and is tried on beta.

**Architecture:** The account stays the `User` row. A migration moves every existing (unconfirmed, Tesla-supplied) `User.email` into a new `tesla_email` column; from then on only the confirmation flow writes `User.email`, together with `email_verified_at`. Two new ways start the existing `site_auth` session: a one-time emailed challenge (link token and code, stored hashed in Postgres) and a passkey verified with SimpleWebAuthn. Session issuance is pulled out of the Tesla callback into one function that all three sign-in methods call. A GitHub Actions job syncs Resend contacts with the full-access key, which never goes on Vercel.

**Tech Stack:** Next.js 16 App Router in `cmd/next-app`, TypeScript, Vitest, `pg`, `resend` 6.x (already installed), `@simplewebauthn/server` and `@simplewebauthn/browser` 13.x (new), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md`: "Account and sign-in", "Matching existing users" (step 2 and the Tesla/confirmed email split only), "Email (Resend)", "Pieces" item 3.

## Scope

In this piece:
- The `tesla_email` / `User.email` split and `email_verified_at`.
- Emailed link + code sign-in, resend and rate limits.
- Matching a confirmed address to an account: an existing confirmed address first, then a unique `tesla_email` match (spec "Email match"), otherwise a new empty account.
- Passkeys: register, sign in (button and autofill), list, remove, and the "Use Face ID / Touch ID next time?" offer.
- Email change, which also covers confirming an email for the first time, with a notice to the old address.
- The 90-day session cap, the daily contact sync, and Resend `rate_limit_exceeded` handling (parked from piece 2).

Left for piece 4: the gate and new reauth reasons, the old-domain carry-over, folding an empty account into an existing one when Tesla connects, connecting Tesla to an email-only account, TRMNL QR pause, and `/oauth/authorize` sign-in. Until then, an email-only account (no Tesla) can sign in and reach only `/account`.

## Global Constraints

- **Switch.** `accountsSignInEnabled()` is true only when `process.env.ACCOUNTS_SIGN_IN === 'on'`, read on every call. When it is off, every new page and API route in this plan returns 404, and `/account` is not linked from anywhere. The migration, the column split, the session issuer, the 90-day cap and the contact sync run regardless.
- **Passkeys are bound to a domain.** `webauthnRelyingParty()` returns `{ rpId, origin: 'https://' + rpId }` from `WEBAUTHN_RP_ID`, or `null` when it is unset. Passkey UI and routes exist only when the switch is on, the RP is configured and the request host equals `rpId`. Beta: `WEBAUTHN_RP_ID=pwusagebeta.fm.rodeo`. Production: `gridsquirrel.app`, so no passkey UI ships on pwusage.fm.rodeo. RP name `Grid Squirrel`.
- **Challenge.** One email = one link and one 6-digit code (`crypto.randomInt(0, 1_000_000)`, zero-padded), valid 15 minutes, single use; completing either consumes both. At most 5 wrong codes, then the challenge is dead. The link token is 32 random bytes, base64url. Both are stored only as HMAC-SHA256(`AUTH_SECRET`, `<challengeId>:<secret>`) hex digests, compared in constant time.
- **Rate limits** (fixed windows in Postgres, shared by all instances):
  - sign-in and change emails: 5 per address per hour, 20 per IP per hour;
  - code checks: 30 per IP per hour.
  A database error fails closed with 503, except a missing table, which is let through (the same as `GrantRateLimit`). The address bucket key is `email:` + sha256 of the normalized address; the IP bucket key is `ip:` + sha256 of the IP. Never store a raw address or IP.
- **No account enumeration.** Starting a sign-in always answers `{ ok: true, challengeId }` with the same shape whether or not an account exists, and also when the send is suppressed, except for `quota_exceeded` and `rate_limited`, which return 429 with `retryAfter`.
- **Copy** follows `docs/voice-and-terms.md`. Quota message, verbatim: "We couldn't send your email right now. Try again after {time}." Format the time in the viewer's locale, from the ISO string, on the client.
- **Email body** (spec, verbatim requirements): subject `Your Grid Squirrel sign-in code is 123456`. Plain text first line `Your Grid Squirrel sign-in code is 123456.`, then the link, then the last line `@<rpHost> #123456`, where `rpHost` is the host of `NEXT_PUBLIC_APP_URL`. The HTML part carries the same text. Email change uses the same layout with "confirmation code".
- **Code field** (web): exactly `<input type="text" autocomplete="one-time-code" inputmode="numeric" pattern="\d{6}" maxlength="6" required>` (`maxlength` 6 applies after stripping; see Task 8), with a visible label, one field, never split boxes. Strip spaces and dashes from pasted input. Submit automatically at six digits.
- **Logging.** `logEvent` only. Never log an address, IP, code, token, credential ID or public key. Name accounts with `accountFingerprint(userId)` (`src/lib/observability.ts`). Event fields go to the `data` map; add nothing to `TOP_LEVEL_FIELDS`.
- **Migrations.** Create them with `npm run db:migration:create <name>`, keep them idempotent, and give every new table RLS + revoke + grant `service_role` (see `cmd/next-app/AGENTS.md`).
- **Load-bearing auth.** Keep `session_version` revocation, `RevokedWebSession`, `tokenPredatesAccount` and the Tesla subject-binding rules in `Authentication.md` "Email uniqueness". Tesla matching moves to `tesla_email` and never reads `User.email`.
- No `any`. Files are kebab-case. Tests use `@example.com` addresses only (public repo). Commit with `git -c commit.gpgsign=false commit`.
- Verification before each commit, from `cmd/next-app`: the task's tests, then `npm run typecheck`; at the end of the plan, `npm run lint && npm run typecheck && npm test -- --run && npm run build`.

## Review Focus

1. **Mail scanners opening the link.** Security filters (Outlook Safe Links, corporate gateways) fetch every URL in an email. Expected: `GET /sign-in/link` only renders a "Continue signing in" button and consumes nothing; only the button's POST consumes the token (Task 8 test).
2. **A Tesla login after the split overwriting the confirmed address.** Expected: Tesla sign-in writes only `tesla_email`; an account whose `User.email` is confirmed keeps it unchanged after any Tesla login (Task 1 Postgres test).
3. **Two tabs completing sign-ins for the same new address at the same moment.** Expected: one account, not two. The second insert hits the unique index, re-reads, and signs in to the same row (Task 6 test).
4. **An email-only account reaching crons and pages built for Tesla accounts.** Expected: refresh, membership, import and Battery Saver jobs skip it (no refresh token), and `/profile` and site pages send it to sign-in or `/products` rather than erroring (Task 6 test over the cron selectors).
5. **A passkey made on one host used on another.** Expected: verification passes only `expectedRPID: rpId` and `expectedOrigin: origin`; options requested on a host other than `rpId` return 404 (Task 10 test).

---

### Task 1: Split Tesla email from confirmed email

**Files:**
- Create: `cmd/next-app/db-migrations/<generated>_user_tesla_email.sql`
- Modify: `cmd/next-app/src/lib/user-repo.ts` (`getByEmail`, the Tesla upsert at ~283–300, `getSiteMemberEmails`, `getUserEmail`, `getAllUsers`, remove `updateUserEmail`)
- Modify: `cmd/next-app/src/lib/tesla-auth-service.ts` (every email lookup or write used for Tesla matching, ~431–470 and ~697–870)
- Modify: `cmd/next-app/src/app/api/trmnl/webhook/route.ts` (delete `syncUserEmail` and both calls)
- Modify: display readers: `site-repo.ts:932`, `tariff-timeline-repo.ts:1374,1389,4671`, `account-deletion-repo.ts:60`, `ev-calendar/ev-calendar-repo.ts`, `app/admin/AdminDashboard.tsx:86`, `app/profile/page.tsx`
- Modify: `cmd/next-app/src/lib/db.ts` `User` type (`tesla_email: string | null; email_verified_at: Date | null`)
- Modify: `cmd/next-app/src/app/privacy/page.tsx` (remove "If your Grid Squirrel account has no email address, we may fill it from the email supplied by TRMNL."; update the "Updated" date)
- Test: `cmd/next-app/src/lib/user-tesla-email.postgres.test.ts` (follow `user-connection-client.postgres.test.ts` for setup and skip rules)

**Interfaces:**
- Produces:
  - Columns `"User".tesla_email text NULL` and `"User".email_verified_at timestamptz NULL`, plus unique index `idx_user_tesla_email_lower ON "User" (lower(tesla_email))`.
  - `UserRepo.getByTeslaEmail(email: string): Promise<User | null>`, which replaces Tesla callers of `getByEmail`.
  - `UserRepo.getByConfirmedEmail(email: string): Promise<User | null>` (`lower(email) = lower($1) AND email_verified_at IS NOT NULL`).
  - SQL display expression `COALESCE(u.email, u.tesla_email)` wherever a person's address is *shown* (member lists, "Edited by", admin, deletion notices, calendar decline matching).

- [ ] **Step 1: Generate the migration** and write it:
  - `ADD COLUMN IF NOT EXISTS tesla_email text`.
  - `ADD COLUMN IF NOT EXISTS email_verified_at timestamptz`.
  - Then, idempotently: `UPDATE "User" SET tesla_email = email, email = NULL WHERE email IS NOT NULL AND email_verified_at IS NULL AND tesla_email IS NULL`.
  - Then `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_tesla_email_lower ON "User" (lower(tesla_email))`.
  - Keep `idx_user_email_lower` as it is.
  - Comment why: none of today's addresses were confirmed by the user (spec).
- [ ] **Step 2: Write the failing Postgres tests:**
  - `migration moves an unconfirmed email to tesla_email and leaves email null`
  - `running the migration twice changes nothing`
  - `a Tesla sign-in stores the profile email in tesla_email only`
  - `a Tesla sign-in never changes a confirmed User.email`: seed `email='me@example.com', email_verified_at=now()`, sign in with Tesla email `other@example.com`, and expect `email` unchanged and `tesla_email='other@example.com'`.
  - `the email-uniqueness conflict still fires on tesla_email`: the existing identity-conflict test, moved to the new column.
- [ ] **Step 3: Run** `npm test -- --run src/lib/user-tesla-email.postgres.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Tesla writes `tesla_email = COALESCE(EXCLUDED.tesla_email, "User".tesla_email)`; never `email`.
  - Tesla matching uses `getByTeslaEmail`.
  - Display readers use the COALESCE expression.
  - Remove the TRMNL fill (the account email is no longer something TRMNL may write).
  - Run `grep -rn "\bemail\b" src --include=*.ts --include=*.tsx` and record every remaining `User.email` reader in the commit message, each marked as confirmed-only or display.
- [ ] **Step 5: Run** the new test, `src/lib/tesla-auth-service.test.ts`, `src/lib/tesla-auth-identity-postgres.test.ts`, `src/lib/user-repo.test.ts` and the TRMNL webhook tests. Expected: PASS. Fix any test that asserted the old column.
- [ ] **Step 6: Commit** `feat(accounts): keep the Tesla email apart from the confirmed email`.

### Task 2: One session issuer and a 90-day cap

**Files:**
- Create: `cmd/next-app/src/lib/web-session.ts`
- Modify: `cmd/next-app/src/lib/auth-jwt.ts` (`MAX_SESSION_DAYS = 90`)
- Modify: `cmd/next-app/src/app/auth/tesla-callback/route.ts:219-235` (call the issuer)
- Test: `cmd/next-app/src/lib/web-session.test.ts`, `cmd/next-app/src/lib/auth-jwt.test.ts`

**Interfaces:**
- Produces:
  - `type SessionMethod = 'tesla' | 'email' | 'passkey'`
  - `issueWebSession(userId: string, request: Request, method: SessionMethod): Promise<void>`. It loads sites (`SiteRepo.getSitesForUser`), roles and `session_version` (`UserRepo.getAuthState`), signs with `signSiteToken`, and sets `site_auth` (`httpOnly`, `secure` by `isSecureRequest(request)`, `maxAge: COOKIE_MAX_AGE_SECONDS`, `path: '/'`, `sameSite: 'lax'`) through `cookies()`. It logs `auth.session.issued { method, account: accountFingerprint(userId), siteCount }`.
  - `safeCallbackPath(value: string | null | undefined): string | null`, moved out of the callback's inline check (starts with `/`, not `//` or `/\`).

- [ ] **Step 1: Write the failing tests:**
  - `issueWebSession sets site_auth with the account's current session_version and sites`
  - `issueWebSession issues a session for an account with no sites` (email-only accounts)
  - `a session older than 90 days is rejected and one 89 days old is accepted`
  - `safeCallbackPath rejects //evil.example and /\\evil.example`
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement**, then replace the callback's inline signing with `issueWebSession(result.userId, request, 'tesla')`. Keep its zero-site redirect rules: the Tesla path still refuses zero sites, as today. Check that `RevokedWebSession` retention follows `MAX_SESSION_SECONDS`; if it uses a literal 30 days, switch it to the constant.
- [ ] **Step 4: Run** `npm test -- --run src/lib/web-session.test.ts src/lib/auth-jwt.test.ts src/app/auth/tesla-callback`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): issue web sessions from one place and keep them up to 90 days`.

### Task 3: Shared fixed-window counter and auth rate limits

**Files:**
- Create: `cmd/next-app/src/lib/fixed-window-counter.ts`, `cmd/next-app/src/lib/auth-rate-limit.ts`
- Create: `cmd/next-app/db-migrations/<generated>_auth_rate_limit.sql`
- Modify: `cmd/next-app/src/lib/grant-rate-limit.ts` (use the counter; behaviour unchanged)
- Test: `cmd/next-app/src/lib/auth-rate-limit.test.ts`; `grant-rate-limit.test.ts` must still pass unchanged

**Interfaces:**
- Produces:
  - `bumpFixedWindow(table: 'GrantRateLimit' | 'AuthRateLimit', key: string, windowSeconds: number, now: Date): Promise<{ count: number; windowStart: Date }>`, the existing atomic upsert with the table and key column chosen from a fixed map (never interpolate caller strings).
  - `isUndefinedTable(error: unknown): boolean`, moved here.
  - Table `"AuthRateLimit" (bucket text PRIMARY KEY, window_start timestamptz NOT NULL, count int NOT NULL)`, with RLS.
  - `type AuthLimit = 'send_per_address' | 'send_per_ip' | 'verify_per_ip'`, with limits 5/3600 s, 20/3600 s and 30/3600 s.
  - `checkAuthRateLimit(limit: AuthLimit, subject: string, now?: Date): Promise<{ allowed: true } | { allowed: false; reason: 'rate_limited' | 'unavailable'; retryAfterSeconds: number }>`. It hashes `subject` (sha256 hex) into the bucket `<limit>:<hash>`.
  - `requestIp(request: Request): string`: `x-real-ip`, else the first `x-forwarded-for` entry, else `'unknown'`.

- [ ] **Step 1: Write the failing tests** (mock `pool.query` like `grant-rate-limit.test.ts`):
  - `the sixth send to one address in an hour is refused with the seconds left in the window`
  - `buckets never contain the raw address`: assert the SQL param matches `/^send_per_address:[0-9a-f]{64}$/`.
  - `a missing AuthRateLimit table lets the request through`
  - `any other database error refuses with unavailable`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the migration, the counter, the auth limiter and the grant refactor.
- [ ] **Step 4: Run** `npm test -- --run src/lib/auth-rate-limit.test.ts src/lib/grant-rate-limit.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): rate-limit sign-in emails per address and per IP`.

### Task 4: Email sign-in challenges

**Files:**
- Create: `cmd/next-app/db-migrations/<generated>_email_sign_in_challenge.sql`
- Create: `cmd/next-app/src/lib/accounts/email-challenge-repo.ts`, `cmd/next-app/src/lib/accounts/email-challenge-secrets.ts`
- Create: `cmd/next-app/src/lib/accounts/README.md` (what the folder holds; link to `Authentication.md`)
- Test: `cmd/next-app/src/lib/accounts/email-challenge-repo.postgres.test.ts`, `cmd/next-app/src/lib/accounts/email-challenge-secrets.test.ts`

**Interfaces:**
- Produces:
  - Table `"EmailChallenge"` with RLS. It has a 24-hour cleanup on create: delete rows whose `expires_at < now() - interval '1 day'`. Columns:
    - `id uuid PK`
    - `purpose text CHECK (purpose IN ('sign_in','email_change'))`
    - `email text NOT NULL` (normalized)
    - `user_id text NULL REFERENCES "User"(id) ON DELETE CASCADE` (set for `email_change`)
    - `link_hash text NOT NULL`
    - `code_hash text NOT NULL`
    - `failed_attempts int NOT NULL DEFAULT 0`
    - `expires_at timestamptz NOT NULL`
    - `consumed_at timestamptz NULL`
    - `created_at timestamptz NOT NULL DEFAULT now()`
  - `generateChallengeSecrets(): { linkToken: string; code: string }`
  - `hashChallengeSecret(challengeId: string, secret: string): string`
  - `type ChallengePurpose = 'sign_in' | 'email_change'`
  - `createEmailChallenge(input: { purpose: ChallengePurpose; email: string; userId?: string }): Promise<{ challengeId: string; linkToken: string; code: string; expiresAt: Date }>`
  - `type ConsumeResult = { ok: true; purpose: ChallengePurpose; email: string; userId: string | null } | { ok: false; reason: 'unknown' | 'expired' | 'used' | 'bad_secret' | 'too_many_attempts' }`
  - `consumeEmailChallenge(challengeId: string, proof: { kind: 'link' | 'code'; secret: string }): Promise<ConsumeResult>`: one statement, `UPDATE … SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND failed_attempts < 5 AND <hash matches> RETURNING …`. On no row, a second query works out the reason and, for `bad_secret` on a code, increments `failed_attempts`.

- [ ] **Step 1: Write the failing tests:**
  - `a code is six digits and zero-padded`
  - `the stored row holds hashes, not the code or token`
  - `the right code consumes the challenge once; a second use is 'used'`
  - `the link consumes the same challenge; the code then reports 'used'`
  - `a challenge older than 15 minutes is 'expired'`
  - `the fifth wrong code makes even the right code 'too_many_attempts'`
  - `two concurrent consumes of one challenge: exactly one succeeds`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Compute the keyed hash in TypeScript and match it in SQL by equality; because the hash is keyed with `AUTH_SECRET`, a timing difference in that comparison reveals nothing usable.
- [ ] **Step 4: Run** `npm test -- --run src/lib/accounts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): store emailed sign-in challenges hashed and single-use`.

### Task 5: The sign-in email, and retrying Resend's rate limit

**Files:**
- Create: `cmd/next-app/src/lib/accounts/sign-in-email.ts`
- Modify: `cmd/next-app/src/lib/email/send-email.ts`
- Test: `cmd/next-app/src/lib/accounts/sign-in-email.test.ts`, `cmd/next-app/src/lib/email/send-email.test.ts`

**Interfaces:**
- Consumes: `sendEmail(email: OutgoingEmail): Promise<SendEmailResult>`.
- Produces:
  - `buildChallengeEmail(input: { purpose: ChallengePurpose; code: string; link: string; rpHost: string }): { subject: string; text: string; html: string }`
  - `buildEmailChangedNotice(input: { appUrl: string }): { subject: string; text: string; html: string }`, the notice to the old address: subject `Your Grid Squirrel email was changed`. The body says the sign-in email was changed and to write to support if it wasn't them; it never contains the new address.
  - The `sendEmail` change: on `error.name === 'rate_limit_exceeded'`, wait 1,100 ms (injectable sleep) and retry once. If that fails too, return `{ status: 'failed' }` and log `email.send.failed` with `errorName: 'rate_limit_exceeded'`.

- [ ] **Step 1: Write the failing tests:**
  - `subject is 'Your Grid Squirrel sign-in code is 012345'`
  - `the plain text starts with the code sentence and ends with '@gridsquirrel.app #012345'`
  - `email_change says 'confirmation code'`
  - `the HTML escapes the link`
  - `the changed notice never contains an address`
  - `sendEmail retries once on rate_limit_exceeded and returns sent when the retry succeeds`
  - `two rate_limit_exceeded errors return failed after one retry`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- --run src/lib/accounts/sign-in-email.test.ts src/lib/email`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): sign-in code email with Apple autofill layout`.

### Task 6: Pick the account for a confirmed address

**Files:**
- Create: `cmd/next-app/src/lib/accounts/account-for-email.ts`
- Test: `cmd/next-app/src/lib/accounts/account-for-email.postgres.test.ts`

**Interfaces:**
- Consumes: `UserRepo.getByConfirmedEmail`, `UserRepo.getByTeslaEmail` (Task 1).
- Produces:
  - `type AccountMatch = 'confirmed_email' | 'tesla_email' | 'created'`
  - `accountForConfirmedEmail(email: string): Promise<{ userId: string; match: AccountMatch }>`. The order is:
    1. an account with this confirmed email;
    2. an account whose `tesla_email` matches and whose `User.email` is null; set `email` and `email_verified_at = now()` on it;
    3. otherwise insert `{ id: randomUUID(), email, email_verified_at: now(), is_active: true }`.
    On unique violation `23505`, re-run steps 1–2 once.
  - `confirmEmailForAccount(userId: string, email: string): Promise<{ ok: true; previousEmail: string | null } | { ok: false; reason: 'email_in_use' }>`, used by email change. It sets `email` and `email_verified_at`; when another account already holds the address as its confirmed email, it returns `email_in_use`.

- [ ] **Step 1: Write the failing tests:**
  - `a confirmed address signs in to its account`
  - `an address equal to an account's tesla_email signs in to that account and confirms it there`
  - `a tesla_email match on an account that already has a different confirmed email creates a new account`: the spec only matches accounts whose Tesla email is their identity; an account that confirmed another address has moved on.
  - `an unknown address creates an active account with a generated id and no sites`
  - `two concurrent calls for one new address return the same userId`
  - `confirmEmailForAccount refuses an address confirmed on another account`
  - `token-less accounts are never selected by the refresh, membership, Battery Saver and history-import queries`: run each selector's SQL (`site-membership-daily.ts`, `battery-hold-repo.ts:143`, `site-repo.ts:596`, the check-users cron query) against a seeded email-only account.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** If a selector does pick up the email-only account, add `NULLIF(refresh_token, '') IS NOT NULL` to it, with a test.
- [ ] **Step 4: Run** `npm test -- --run src/lib/accounts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): sign in to the account that owns a confirmed address`.

### Task 7: Emailed sign-in API and the switch

**Files:**
- Create: `cmd/next-app/src/lib/accounts/accounts-flag.ts`
- Create: `cmd/next-app/src/lib/accounts/email-sign-in-service.ts`
- Create: `cmd/next-app/src/app/api/auth/email/start/route.ts`, `cmd/next-app/src/app/api/auth/email/verify/route.ts`
- Test: `cmd/next-app/src/lib/accounts/email-sign-in-service.test.ts`, `cmd/next-app/src/app/api/auth/email/start/route.test.ts`, `cmd/next-app/src/app/api/auth/email/verify/route.test.ts`

**Interfaces:**
- Produces:
  - `accountsSignInEnabled(): boolean`
  - `startEmailChallenge(input: { purpose: ChallengePurpose; email: string; userId?: string; ip: string; appUrl: string }): Promise<{ status: 'sent'; challengeId: string } | { status: 'retry_later'; retryAfter: Date } | { status: 'invalid_email' }>`. Order:
    1. Validate (one `@`, a dot in the domain, at most 254 characters).
    2. Check the address and IP limits.
    3. Create the challenge.
    4. Build the link `<appUrl>/sign-in/link?c=<id>&t=<token>`.
    5. Call `sendEmail` with category `sign_in` or `email_change`.

    `quota_exceeded` maps to `retry_later` with its `retryAfter`. A rate limit maps to `retry_later` at now + `retryAfterSeconds`. `suppressed` and `failed` still return `sent` with the challenge id (no enumeration; logged).
  - `POST /api/auth/email/start`:
    - body `{ email: string; callback?: string }`;
    - 404 when the switch is off;
    - 200 `{ challengeId }`, plus two httpOnly cookies (15 min, `sameSite: 'lax'`, path `/`): `email_challenge=<id>`, and `email_callback=<path>` when `safeCallbackPath(callback)` accepts it;
    - 429 `{ error: 'retry_later', retryAfter: ISO }`;
    - 400 `{ error: 'invalid_email' }`.
  - `POST /api/auth/email/verify`:
    - body `{ challengeId: string; code?: string; token?: string }`;
    - checks `verify_per_ip` first;
    - on success with purpose `sign_in`: `accountForConfirmedEmail`, then `issueWebSession(userId, request, 'email')`, clear both cookies, 200 `{ next: <callback or '/account'> }`;
    - on failure: 400 `{ error: reason }`;
    - purpose `email_change` challenges are refused here (400 `unknown`); Task 9 verifies them.
  - Events:
    - `auth.email.requested { purpose, outcome: 'sent'|'suppressed'|'failed'|'quota_exceeded'|'rate_limited'|'invalid' }`
    - `auth.email.verified { purpose, proof: 'link'|'code', match }`
    - `auth.email.verify-failed { purpose?, proof, reason }`

- [ ] **Step 1: Write the failing tests:**
  - `start returns 404 when ACCOUNTS_SIGN_IN is unset`
  - `start answers the same body for a known and an unknown address`
  - `start returns 429 with retryAfter when Resend's daily quota is exceeded`
  - `start returns 429 on the sixth request for one address within the hour`
  - `verify with the right code sets site_auth and returns the saved callback`
  - `verify with a wrong code returns bad_secret and sets no cookie`
  - `verify refuses an email_change challenge`
  - `no logged field contains the address or the code`: capture `logEvent` calls and assert that `JSON.stringify` of their fields does not contain the test address or code.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Wrap both routes with `observeRoute`.
- [ ] **Step 4: Run** `npm test -- --run src/lib/accounts src/app/api/auth/email`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): start and finish emailed sign-in (switched off)`.

### Task 8: Sign-in pages

**Files:**
- Create:
  - `cmd/next-app/src/app/sign-in/page.tsx`: email form, then code form on the same page after start.
  - `cmd/next-app/src/app/sign-in/link/page.tsx`: GET renders a button; the client POSTs `{ challengeId, token }`.
  - `cmd/next-app/src/components/auth/CodeField.tsx`
  - `cmd/next-app/src/components/auth/EmailSignInForm.tsx`
- Test: `cmd/next-app/src/components/auth/CodeField.test.tsx`, `cmd/next-app/src/app/sign-in/page.test.tsx`, `cmd/next-app/src/app/sign-in/link/page.test.tsx`

**Interfaces:**
- Consumes: the Task 7 routes.
- Produces:
  - `<CodeField onComplete={(code: string) => void} />`, rendering the exact input from Global Constraints. `normalizeCodeInput(raw: string): string` strips everything but digits and cuts to 6. It calls `onComplete` once at 6 digits.
  - `/sign-in?callback=<path>&email=<prefill>`: 404 when the switch is off.
  - Screens:
    - Email: label "Email", button "Email me a sign-in code".
    - Check: "Check your inbox", the code field, "Resend code", "Use a different email".
    - Quota: the verbatim message.
  - The resend button stays enabled; repeated presses lean on the rate limit, which shows "Too many codes. Try again after {time}."

- [ ] **Step 1: Write the failing tests:**
  - `CodeField renders one input with autocomplete one-time-code, inputmode numeric, pattern \d{6}`
  - `pasting '123 456' or '123-456' submits 123456 once`
  - `the link page's GET makes no request to verify until the button is pressed`
  - `the quota response shows the try-again message with the time`
  - `/sign-in returns notFound when the switch is off`
  - Keyboard: every control is reachable with Tab (add the page to `src/components/keyboard-access.test.tsx`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `ui/Button` and `ui/Form`, and theme variables per `AGENTS.md` (no hard-coded `bg-white`).
- [ ] **Step 4: Run** `npm test -- --run src/components/auth src/app/sign-in src/components/keyboard-access.test.tsx src/app/contrast.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): sign-in pages with one-time-code autofill`.

### Task 9: Account page and email change

**Files:**
- Create: `cmd/next-app/src/app/account/page.tsx`, `cmd/next-app/src/app/api/account/email/route.ts` (POST start), `cmd/next-app/src/app/api/account/email/verify/route.ts`
- Modify: `cmd/next-app/src/app/profile/page.tsx` (link "Sign-in and email" to `/account` only when the switch is on)
- Test: `cmd/next-app/src/app/account/page.test.tsx`, `cmd/next-app/src/app/api/account/email/route.test.ts`, `cmd/next-app/src/app/api/account/email/verify/route.test.ts`

**Interfaces:**
- Consumes: `startEmailChallenge` (purpose `email_change`, `userId` from the session), `consumeEmailChallenge`, `confirmEmailForAccount`, `buildEmailChangedNotice`.
- Produces:
  - `/account`: needs a session, not Tesla (`resolveReauthReason({ requireTesla: false })`). It shows:
    - the confirmed email, or "No confirmed email yet" with the field pre-filled from `tesla_email`;
    - "Change email" (same code UI);
    - the passkey section (Task 11 fills it);
    - sign out.
  - `POST /api/account/email/verify { challengeId, code?, token? }`: the challenge's `user_id` must equal the session's. On success it sends `buildEmailChangedNotice` to the previous confirmed address when there was one (category `email_change`), and returns 200. Failures: 400 `{ error: reason | 'email_in_use' }`.
  - Email-change links carry `&p=change` (`startEmailChallenge` adds it for purpose `email_change`). The `/sign-in/link` page posts to this route when `p=change` and to `/api/auth/email/verify` otherwise; each route still refuses the other purpose.
  - Events: `auth.email.changed { hadPrevious: boolean }` and `auth.email.change-failed { reason }`.

- [ ] **Step 1: Write the failing tests:**
  - `a signed-in Tesla account with no confirmed email sees the Tesla email pre-filled`
  - `confirming a change replaces User.email and sets email_verified_at`
  - `the old confirmed address gets the notice; a first confirmation sends none`
  - `a challenge started by another account is refused`
  - `an address confirmed on another account returns email_in_use`
  - `/account returns notFound when the switch is off`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- --run src/app/account src/app/api/account src/app/profile`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): confirm or change the account email`.

### Task 10: Passkeys on the server

**Files:**
- Run: `npm install @simplewebauthn/server@^13 @simplewebauthn/browser@^13`
- Create: `cmd/next-app/db-migrations/<generated>_passkeys.sql`
- Create: `cmd/next-app/src/lib/accounts/webauthn-config.ts`, `cmd/next-app/src/lib/accounts/passkey-repo.ts`, `cmd/next-app/src/lib/accounts/passkey-service.ts`
- Create routes:
  - `src/app/api/account/passkeys/route.ts` (GET list)
  - `src/app/api/account/passkeys/[id]/route.ts` (DELETE)
  - `src/app/api/account/passkeys/registration-options/route.ts`
  - `src/app/api/account/passkeys/registration/route.ts`
  - `src/app/api/auth/passkey/options/route.ts`
  - `src/app/api/auth/passkey/verify/route.ts`
- Test: `cmd/next-app/src/lib/accounts/passkey-service.test.ts` (mock `@simplewebauthn/server`), `cmd/next-app/src/lib/accounts/passkey-repo.postgres.test.ts`, one route test per route

**Interfaces:**
- Produces:
  - Tables, both with RLS:
    - `"Passkey"`: `id text PK` (credential ID, base64url), `user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE`, `public_key bytea NOT NULL`, `counter bigint NOT NULL`, `transports text[]`, `backed_up boolean NOT NULL`, `created_at timestamptz DEFAULT now()`, `last_used_at timestamptz`.
    - `"WebAuthnChallenge"`: `id uuid PK`, `purpose text CHECK (purpose IN ('register','authenticate'))`, `user_id text NULL REFERENCES "User"(id) ON DELETE CASCADE`, `challenge text NOT NULL`, `expires_at timestamptz NOT NULL` (5 minutes), `consumed_at timestamptz`.
  - Column `"User".webauthn_user_handle text UNIQUE NULL`: 32 random bytes, base64url, set on first registration. It is never the user id, because legacy ids are email addresses.
  - `webauthnRelyingParty(): { rpId: string; origin: string; rpName: 'Grid Squirrel' } | null`
  - `passkeysAvailable(request: Request): boolean`: switch on, RP set, and the request `host` equals `rpId`. Every route below returns 404 when false.
  - Registration needs a session and a confirmed email (`userName` = the confirmed email). Options pass `excludeCredentials` (the user's passkeys) and `authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }`. The challenge id goes in a `webauthn_challenge` httpOnly cookie (5 minutes).
  - Authentication options set no `allowCredentials` (discoverable, so autofill works).
  - Verify finds the passkey by `response.id` and calls `verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpId, credential: { id, publicKey, counter, transports } })`. It stores the new counter and `last_used_at`, then calls `issueWebSession(userId, request, 'passkey')`. A user without a confirmed email is refused (`no_confirmed_email`).
  - Consuming a challenge is a single-statement `UPDATE … WHERE consumed_at IS NULL AND expires_at > now() RETURNING challenge`.
  - Events:
    - `auth.passkey.registered`
    - `auth.passkey.removed`
    - `auth.passkey.signed-in`
    - `auth.passkey.failed { stage: 'register'|'authenticate', reason: 'unknown_credential'|'challenge'|'verification'|'no_confirmed_email' }`

- [ ] **Step 1: Write the failing tests:**
  - `routes return 404 on a host other than WEBAUTHN_RP_ID`
  - `routes return 404 when WEBAUTHN_RP_ID is unset`
  - `registration requires a confirmed email`
  - `verify passes exactly the configured RP ID and origin`
  - `a reused challenge is refused`
  - `an unknown credential id fails with unknown_credential and issues no session`
  - `a successful sign-in updates counter and last_used_at`
  - `deleting someone else's passkey returns 404`
  - `deleting the account deletes its passkeys`: Postgres test, `ON DELETE CASCADE`. Also check that `account-deletion-repo.ts` has nothing to add.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- --run src/lib/accounts src/app/api/account/passkeys src/app/api/auth/passkey`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): passkey registration and sign-in (switched off)`.

### Task 11: Passkeys in the UI

**Files:**
- Create: `cmd/next-app/src/components/auth/PasskeySignIn.tsx`, `cmd/next-app/src/components/auth/PasskeyList.tsx`, `cmd/next-app/src/app/account/passkey-offer/page.tsx`
- Modify: `cmd/next-app/src/components/auth/EmailSignInForm.tsx`, `cmd/next-app/src/app/account/page.tsx`, `cmd/next-app/src/app/api/auth/email/verify/route.ts`
- Test: `PasskeySignIn.test.tsx`, `PasskeyList.test.tsx`, `cmd/next-app/src/app/account/passkey-offer/page.test.tsx`

**Interfaces:**
- Consumes: the Task 10 routes; `startAuthentication` and `startRegistration` (`optionsJSON`, `useBrowserAutofill`), `browserSupportsWebAuthn` and `browserSupportsWebAuthnAutofill` from `@simplewebauthn/browser`.
- Produces:
  - When passkeys are available:
    - the email field gets `autocomplete="username webauthn"`;
    - on mount, if autofill is supported, call `startAuthentication({ optionsJSON, useBrowserAutofill: true })`;
    - add a "Sign in with a passkey" button.
    When passkeys are unavailable, none of this renders.
  - After an emailed sign-in, verify returns `next: '/account/passkey-offer?next=<callback>'` when passkeys are available, the cookie `passkey_offer_seen` is absent and the account has no passkeys. The offer page shows:
    - "Use Face ID or Touch ID next time?";
    - "Add a passkey", which registers then continues;
    - "Not now", which sets `passkey_offer_seen` for 365 days and continues.
  - `PasskeyList` on `/account`: each passkey's added date and last-used date, a "Remove" button per passkey with a `ui/Dialog` confirmation, and "Add a passkey". If the last passkey is removed, sign-in falls back to email; say so in the dialog.

- [ ] **Step 1: Write the failing tests:**
  - `no passkey UI renders when passkeys are unavailable`
  - `the email field carries username webauthn when available`
  - `verify sends a first-time device to the passkey offer and a second visit straight to next`
  - `removing a passkey asks for confirmation and refreshes the list`
  - Keyboard access for the offer page and list.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- --run src/components/auth src/app/account src/components/keyboard-access.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(accounts): passkey sign-in, offer and management screens`.

### Task 12: Daily Resend contact sync

**Files:**
- Create: `cmd/next-app/src/lib/email/contact-sync.ts`, `cmd/next-app/scripts/sync-resend-contacts.ts`, `.github/workflows/sync-resend-contacts.yml`
- Test: `cmd/next-app/src/lib/email/contact-sync.test.ts`

**Interfaces:**
- Produces:
  - `planContactSync(desired: string[], existing: { email: string; id: string }[]): { add: string[]; remove: string[] }`. It compares normalized addresses and never touches a contact that stays (Resend keeps its unsubscribe state).
  - `syncResendContacts(deps: { listConfirmedEmails(): Promise<string[]>; listSegmentContacts(): Promise<{ email: string; id: string }[]>; addContact(email: string): Promise<void>; removeContact(id: string): Promise<void> }): Promise<{ added: number; removed: number; kept: number; failed: number }>`
  - Desired addresses: `SELECT email FROM "User" WHERE email IS NOT NULL AND email_verified_at IS NOT NULL AND is_active = true`.
  - The script:
    - needs `RESEND_FULL_ACCESS_KEY`, `RESEND_SEGMENT_ID` and `DATABASE_URL`, and exits 1 naming the first missing one (the name only);
    - pages through the segment's contacts, creates new ones with `segments: [{ id }]`, and deletes the contacts (`contacts.remove`, not just the segment link) whose account is gone. Deleting forgets the person, opt-out included: a deleted account leaves nothing behind (user decision, 2026-12-15). Someone who later signs up again starts subscribed and can unsubscribe from any broadcast;
    - prints the counts only;
    - exits 1 if `failed > 0`;
    - refuses to run when `RESEND_FULL_ACCESS_KEY` is absent, and never reads `RESEND_API_KEY`.
  - Workflow: `schedule: - cron: '17 10 * * *'` plus `workflow_dispatch`, Node 24, `npm ci` in `cmd/next-app`, then `npx tsx scripts/sync-resend-contacts.ts`, with secrets `RESEND_FULL_ACCESS_KEY`, `RESEND_SEGMENT_ID` and `DATABASE_URL`. A failed run notifies through GitHub's default failure email.

- [ ] **Step 1: Write the failing tests:**
  - `adds new confirmed addresses and removes contacts whose account is gone`
  - `case and spaces do not cause a remove-and-add`
  - `a contact that stays is not updated`
  - `one failed add is counted and the rest continue`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Check the current Resend SDK contact and segment calls with Context7 (`/resend/resend-node`) before writing the script.
- [ ] **Step 4: Run** `npm test -- --run src/lib/email/contact-sync.test.ts`. Expected: PASS. Also run the script with no env: it exits 1 naming `RESEND_FULL_ACCESS_KEY`.
- [ ] **Step 5: Commit** `feat(email): sync confirmed emails to a Resend segment daily`.

### Task 13: Docs, monitors and full verification

**Files:**
- Modify:
  - `Authentication.md`: new section "Emailed sign-in and passkeys", covering the switch, the challenge, account matching, sessions issued by `issueWebSession`, the 90-day cap, passkeys bound to `WEBAUTHN_RP_ID`, and the `tesla_email` / `User.email` split.
  - `DesignDecisions.md`: why `tesla_email` is separate; why the link page needs a button press.
  - `docs/operations/observability.md`:
    - the new events;
    - change "Tesla app monitors (add in Axiom…)" and "Email monitors (create after…)" to say they are configured (8 monitors, 2026-12-14);
    - add the piece 3 monitors to create at launch:
      - "Sign-in code guessing": `auth.email.verify-failed` with reason `too_many_attempts`, 10 or more in 1 hour.
      - "Sign-in emails rate-limited": `auth.email.requested` with outcome `rate_limited`, 20 or more in 1 hour.
      - "Passkey failures": `auth.passkey.failed`, 10 or more in 1 hour, by `stage`.
    - Operator first check: group by `reason`/`outcome` in the `data` map.
  - `docs/operations/email.md`: the sign-in email layout; the contact sync and its secrets.
  - `cmd/next-app/README.md` and `cmd/next-app/example.env`: `ACCOUNTS_SIGN_IN`, `WEBAUTHN_RP_ID`; script-only `RESEND_FULL_ACCESS_KEY`, `RESEND_SEGMENT_ID`.
  - `TODO.md`: manual steps (below).
  - The privacy page: passkeys store only a public key and dates; account email is confirmed by you. Update the "Updated" date.

- [ ] **Step 1: Write the docs** above. Remove anything that duplicates `Authentication.md`.
- [ ] **Step 2: Run** from `cmd/next-app`: `npm run lint && npm run typecheck && npm test -- --run && npm run build`. Expected: all pass, no warnings.
- [ ] **Step 3: Commit** `docs(accounts): emailed sign-in, passkeys and contact sync`.

## Manual steps (user, after merge; listed in TODO.md)

1. Vercel Preview env: `ACCOUNTS_SIGN_IN=on`, `WEBAUTHN_RP_ID=pwusagebeta.fm.rodeo`, and `EMAIL_ALLOWLIST` with the testers' addresses. Then redeploy beta.
2. Resend: create a segment "Grid Squirrel users". GitHub secrets: `RESEND_FULL_ACCESS_KEY` (a full-access key, GitHub only) and `RESEND_SEGMENT_ID`. Run the workflow once by hand.
3. Production stays off: set nothing there until piece 6.

## Testing on beta (what proves this piece)

Run these on beta after manual step 1, and record the results in the PR:

1. **New user by code.** Sign in with an allowlisted address that has no account: one email arrives, with the code in the subject and the first line. Typing it signs you in to an empty `/account`.
2. **Apple autofill.** On iPhone with Apple Mail, and on a Mac with Mail and Safari: the code is offered above the keyboard or in the field, and filling it submits on its own. This is a spec launch requirement; record the result.
3. **Link on another device.** Open the link on a second device: the link page waits for the button and then signs that device in. Opening the link and then typing the code reports the code as used.
4. **Existing user by Tesla email.** On beta's copy of production, use an allowlisted address equal to a test account's `tesla_email`: sign-in lands on that account. Its data is there, and `User.email` is now confirmed.
5. **Wrong code and limits.** Five wrong codes kill the challenge. A sixth send to one address within the hour shows "Try again after…".
6. **Passkey.** Accept the offer, sign out, then sign in with the passkey from the button and from autofill. Remove it on `/account`; email sign-in still works.
7. **Email change.** Change to a second allowlisted address: the code goes to the new address, the old address gets the notice, and sign-in now uses the new one.
8. **Tesla sign-in unchanged.** A Tesla login on beta still works, and its email lands in `tesla_email`.
9. **Switch off.** In production `/sign-in` and `/account` return 404, there is no passkey UI, and Tesla sign-in works as before.
10. **Logs.** In Axiom (preview), the `auth.*` events show outcomes and fingerprints, never an address or a code.
11. **Contact sync.** The manual workflow run prints counts. The beta tester address is not in it, because beta confirms against the Dev DB and the job reads production, where nobody has confirmed yet; expect `added: 0`.
