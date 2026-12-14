# Email via Resend (piece 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A server-side email module that sends transactional mail through Resend, never emails real users outside production, turns Resend's quota errors into a "try again after" time, and keeps Resend contacts in step with accounts. It ships switched off: nothing in the product sends mail until piece 3 calls it.

**Architecture:** New folder `cmd/next-app/src/lib/email/`. `email-config.ts` decides whether an address may be emailed (production: yes; everywhere else: only an allowlist) and holds the sender identity. `send-email.ts` wraps `resend.emails.send` and returns a typed result instead of throwing. `contacts.ts` adds and removes Resend contacts in the broadcast segment with a separate full-access key, and is a logged no-op when that key is unset. Account deletion removes the deleted account's contact. A script sends a test email to check delivery end to end.

**Tech Stack:** Next.js 16 (App Router) in `cmd/next-app`, TypeScript, Vitest, `pg`, Resend Node SDK (`resend`, latest 6.x).

**Spec:** `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md` ("Email (Resend)", "Anti-goals", "Pieces" item 2).

## Global Constraints

- Sender `Grid Squirrel <hello@mail.gridsquirrel.app>`, reply-to `support@gridsquirrel.app` (`mail.` has no MX, so replies must go to the root domain).
- Production is `process.env.VERCEL_ENV === 'production'`. Beta runs as `preview`, so it counts as non-production. Local and CI have no `VERCEL_ENV`, so they count as non-production too.
- Non-production sends only to addresses in `EMAIL_ALLOWLIST` (comma-separated). It logs and drops everything else: the Dev database keeps real user emails.
- Resend free plan: 100 transactional emails per UTC day, 3,000 per month. A `daily_quota_exceeded` error resets at midnight UTC, and `monthly_quota_exceeded` at the start of the next UTC month.
- Every Resend SDK call returns `{ data, error }`. Check `error` and never assume a throw. Also catch throws (network).
- `RESEND_API_KEY` is a sending-only key. It can't manage contacts, so contacts use `RESEND_CONTACTS_API_KEY` (full access) and `RESEND_USERS_SEGMENT_ID`.
- Logging goes through `logEvent` (`src/lib/observability.ts`). Never log an address, a subject or a body. Field names containing `email` are redacted anyway; log `category` and outcome only.
- Copy follows `docs/voice-and-terms.md`. Public repo: no real addresses in tests or docs (use `@example.com`).
- Commit with `git -c commit.gpgsign=false commit`.

## Review Focus

1. **An allowlist bypass through a crafted recipient** such as `"tester@example.com, someone@example.org"`, or the same address with different case or spaces. Expected: exact-match after trim plus lowercase, so the first is suppressed and the second matches (Task 1).
2. **Resend throws instead of returning `error`** (network failure, DNS). Expected: `sendEmail` resolves `{ status: 'failed' }` and never rejects, so a sign-in page shows an error rather than a 500 (Task 2).
3. **A quota error at 23:59:59 UTC.** Expected: `retryAfter` is 00:00 UTC on the next day, not the same day; monthly rolls the year in December (Task 2).
4. **Re-adding a contact who unsubscribed.** Expected: the add never sends `unsubscribed`, and it never updates an existing contact, so Resend keeps their opt-out (Task 3).
5. **Account deletion when Resend is down or the contacts key is unset.** Expected: the account is still deleted and the result is unchanged. A failure is logged with the account fingerprint so the contact can be removed by hand (Task 4).

---

### Task 1: Email config and the non-production allowlist

**Files:**
- Create: `cmd/next-app/src/lib/email/email-config.ts`
- Test: `cmd/next-app/src/lib/email/email-config.test.ts`

**Interfaces:**
- Produces:
  - `EMAIL_FROM = 'Grid Squirrel <hello@mail.gridsquirrel.app>'`
  - `EMAIL_REPLY_TO = 'support@gridsquirrel.app'`
  - `normalizeEmailAddress(address: string): string` (trim + lowercase)
  - `isProductionEmail(): boolean`
  - `mayEmail(address: string): boolean`

- [ ] **Step 1: Write the failing tests** (use `vi.stubEnv` / `vi.unstubAllEnvs` in `afterEach`):

```ts
it('production may email anyone', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('EMAIL_ALLOWLIST', '');
    expect(mayEmail('anyone@example.org')).toBe(true);
});
it('preview, local and unset VERCEL_ENV email only the allowlist', () => {
    for (const env of ['preview', 'development', '']) {
        vi.stubEnv('VERCEL_ENV', env);
        vi.stubEnv('EMAIL_ALLOWLIST', ' Tester@Example.com ,other@example.com');
        expect(mayEmail('tester@example.com')).toBe(true);
        expect(mayEmail('  TESTER@example.COM ')).toBe(true);
        expect(mayEmail('someone@example.org')).toBe(false);
    }
});
it('an unset or empty allowlist emails nobody outside production', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EMAIL_ALLOWLIST', '');
    expect(mayEmail('tester@example.com')).toBe(false);
});
it('a multi-recipient string never matches an allowlist entry', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('EMAIL_ALLOWLIST', 'tester@example.com');
    expect(mayEmail('tester@example.com, someone@example.org')).toBe(false);
    expect(mayEmail('tester@example.com;someone@example.org')).toBe(false);
});
```

- [ ] **Step 2: Run** `cd cmd/next-app && npx vitest run src/lib/email/email-config.test.ts`. Expected: FAIL because the module isn't found.

- [ ] **Step 3: Implement** the Produces list in `email-config.ts`. Read `process.env` on every call, never memoized (same reason as `requireEnv` in `src/lib/env.ts`). The allowlist is the comma-split, normalized, non-empty entries, and matching is exact set membership.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(email): sender identity and non-production allowlist`.

### Task 2: `sendEmail` with typed results and quota handling

**Files:**
- Modify: `cmd/next-app/package.json` and the lockfile (`npm install resend@^6`, run from `cmd/next-app`)
- Create: `cmd/next-app/src/lib/email/send-email.ts`
- Test: `cmd/next-app/src/lib/email/send-email.test.ts`

**Interfaces:**
- Consumes: `EMAIL_FROM`, `EMAIL_REPLY_TO`, `mayEmail`, `normalizeEmailAddress`, `isProductionEmail` (Task 1); `logEvent`, `errorFields` (`src/lib/observability.ts`).
- Produces:

```ts
export type EmailCategory = 'sign_in' | 'email_change' | 'test';
export interface OutgoingEmail {
    to: string;              // one address
    subject: string;
    text: string;            // always sent: code autofill needs the plain-text part (spec)
    html: string;
    category: EmailCategory;
    idempotencyKey?: string;
}
export type SendEmailResult =
    | { status: 'sent'; id: string }
    | { status: 'suppressed' }                      // non-production, not allowlisted
    | { status: 'quota_exceeded'; retryAfter: Date }
    | { status: 'failed' };
export function sendEmail(message: OutgoingEmail, now?: Date): Promise<SendEmailResult>;
export function quotaRetryAfter(errorName: string, now: Date): Date | undefined;
```

- [ ] **Step 1: Write the failing tests.** Mock the SDK with `vi.mock('resend', () => ({ Resend: vi.fn(() => ({ emails: { send: mocks.send } })) }))` and `vi.mock('../observability', …)`. Use the `vi.hoisted` mocks pattern from `src/lib/account-deletion-service.test.ts`. Stub `RESEND_API_KEY=re_test`, `VERCEL_ENV=production`, unless a test says otherwise:
  - `sends from the Grid Squirrel sender with reply-to, text, html and a category tag`: `mocks.send` is called once with an object containing `{ from: EMAIL_FROM, replyTo: EMAIL_REPLY_TO, to: 'tester@example.com', subject, text, html, tags: [{ name: 'category', value: 'sign_in' }] }`. The result is `{ status: 'sent', id: 'em_1' }` when the mock resolves `{ data: { id: 'em_1' }, error: null }`.
  - `trims and lowercases the recipient`: `to: ' Tester@Example.com '` is sent as `'tester@example.com'`.
  - `passes idempotencyKey as the second argument`: `{ idempotencyKey: 'k1' }`, and no second argument when it's absent.
  - `suppresses a non-allowlisted address outside production`: with `VERCEL_ENV=preview` and `EMAIL_ALLOWLIST=tester@example.com`, sending to `someone@example.org` returns `{ status: 'suppressed' }`, `mocks.send` is not called, and `logEvent('info', 'email.send.suppressed', { category })` is logged.
  - `maps daily_quota_exceeded to the next UTC midnight`: the mock resolves `{ data: null, error: { name: 'daily_quota_exceeded', message: 'x' } }`, `now = new Date('2026-12-14T23:59:59Z')`, and the result is `{ status: 'quota_exceeded', retryAfter: new Date('2026-12-15T00:00:00Z') }`. It logs `warn` `email.send.quota-exceeded`.
  - `maps monthly_quota_exceeded to the first of next UTC month`: `now = 2026-12-31T12:00:00Z` gives `2027-01-01T00:00:00Z`.
  - `any other Resend error is failed`: `{ name: 'validation_error' }` gives `{ status: 'failed' }` and an `error` log `email.send.failed` with `{ category, errorName: 'validation_error' }`.
  - `a thrown SDK error is failed, not a rejection`: `mocks.send.mockRejectedValue(new Error('ECONNRESET'))` makes `sendEmail` resolve `{ status: 'failed' }`.
  - `a missing RESEND_API_KEY is failed without calling Resend`: log `error` `email.send.unconfigured`, and `mocks.send` is not called.
  - `quotaRetryAfter returns undefined for other errors`: `quotaRetryAfter('rate_limit_exceeded', now)` is `undefined`.

- [ ] **Step 2: Run** `npx vitest run src/lib/email/send-email.test.ts`. Expected: FAIL because the module isn't found.

- [ ] **Step 3: Implement** `send-email.ts`. Order of operations:
  1. Normalize `to`.
  2. If `!mayEmail(to)`, return suppressed.
  3. If the key is missing, return failed and log unconfigured.
  4. Construct `new Resend(key)` per call (cheap, and keeps env changes visible to tests).
  5. Call `emails.send` inside try/catch.
  6. Map the error with `quotaRetryAfter` before falling back to failed.
  7. Log `info` `email.send.sent` with `{ category, resendId }` on success.

  Read the key with `process.env.RESEND_API_KEY?.trim()`, not `requireEnv`, so a missing key becomes a result and not a throw. Never put `to`, `subject`, `text` or `html` in a log field.

- [ ] **Step 4: Run** the same command. Expected: PASS. Then run `npx tsc --noEmit` and `npx eslint src/lib/email`. Expected: clean.

- [ ] **Step 5: Commit** `feat(email): send through Resend with typed quota results`.

### Task 3: Resend contact sync

**Files:**
- Create: `cmd/next-app/src/lib/email/contacts.ts`
- Test: `cmd/next-app/src/lib/email/contacts.test.ts`

**Interfaces:**
- Consumes: `mayEmail`, `normalizeEmailAddress` (Task 1); `logEvent`, `errorFields`.
- Produces:

```ts
export type ContactSyncResult = 'done' | 'skipped' | 'failed';
/** Adds the address to the users segment. Never changes an existing contact's subscription. */
export function addContact(email: string): Promise<ContactSyncResult>;
/** Deletes the contact. An unknown contact counts as done. */
export function removeContact(email: string): Promise<ContactSyncResult>;
```

Piece 3 calls `addContact` when an email is confirmed. On an email change it calls `removeContact(old)` and `addContact(new)`; carrying an unsubscribe across that change is piece 3's job. Neither function ever rejects.

- [ ] **Step 1: Write the failing tests.** Mock `resend` with `contacts: { create: mocks.create, remove: mocks.remove, segments: { add: mocks.segmentAdd } }`. Stub `RESEND_CONTACTS_API_KEY=re_full`, `RESEND_USERS_SEGMENT_ID=seg_1`, `VERCEL_ENV=production`:
  - `addContact creates the contact, then adds it to the users segment`: `mocks.create` is called with exactly `{ email: 'tester@example.com' }`, with no `unsubscribed` key. Then `mocks.segmentAdd` is called with `{ email: 'tester@example.com', segmentId: 'seg_1' }`. The result is `'done'`.
  - `addContact on an existing contact still adds it to the segment and never updates it`: `mocks.create` resolves `{ data: null, error: { name: 'validation_error' } }`, `mocks.segmentAdd` succeeds, and the result is `'done'`. No `update` exists on the mock, so any call to it would throw.
  - `addContact is failed when adding to the segment fails`, with an `error` log `email.contact.add-failed`.
  - `removeContact deletes by email`: `mocks.remove` is called with `{ email: 'tester@example.com' }` and the result is `'done'`. A `{ name: 'not_found' }` error is also `'done'`. Any other error, or a throw, is `'failed'` with a log `email.contact.remove-failed`.
  - `both skip when the contacts key or segment id is unset`: the result is `'skipped'`, no SDK call is made, and an `info` log `email.contact.unconfigured` is written.
  - `both skip a non-allowlisted address outside production`: with `VERCEL_ENV=preview` and an empty allowlist, the result is `'skipped'` and no SDK call is made.
  - `addresses are normalized`: `' Tester@Example.com '` is sent as `'tester@example.com'`.

- [ ] **Step 2: Run** `npx vitest run src/lib/email/contacts.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `contacts.ts`. Do the add as create-then-segment-add and ignore the create error: whether the contact already existed or not, a successful segment add proves the contact exists. This keeps the code independent of Resend's "already exists" error name. Before writing the calls, check the exact SDK shapes for `contacts.create`, `contacts.remove` and `contacts.segments.add` in the installed `resend` types (`node_modules/resend/dist/index.d.ts`).

- [ ] **Step 4: Run** the tests. Expected: PASS. Then run `tsc` and `eslint`. Expected: clean.

- [ ] **Step 5: Commit** `feat(email): sync Resend contacts for announcements`.

### Task 4: Account deletion removes the Resend contact

**Files:**
- Modify: `cmd/next-app/src/lib/account-deletion-repo.ts`: `AccountDeletionCommitResult` and the `SELECT id FROM "User" WHERE id = $1 FOR UPDATE` in `deleteAccount`
- Modify: `cmd/next-app/src/lib/account-deletion-service.ts` (`deleteAccount`, after the sweep and before the `completed` log)
- Test: `cmd/next-app/src/lib/account-deletion-service.test.ts`, `cmd/next-app/src/lib/account-deletion-postgres.test.ts`

**Interfaces:**
- Consumes: `removeContact` (Task 3).
- Produces: `AccountDeletionCommitResult` gains `contactEmails: string[]`. These are the deleted account's non-empty addresses, read under the same `FOR UPDATE` lock, so a concurrent change can't slip past. Today that is `User.email`; piece 3 adds `tesla_email` to this list. When the user row isn't found, it is `[]`.

- [ ] **Step 1: Write the failing tests.**
  - Service (mock `./email/contacts` with `removeContact: mocks.removeContact`; extend the existing `mocks.repoDelete` results with `contactEmails`):
    - `removes each deleted address from Resend after the account is deleted`: `repoDelete` resolves `{ deletedSiteIds: [], survivingSiteIds: [], contactEmails: ['tester@example.com'] }`. `mocks.removeContact` is called with `'tester@example.com'`, after `repoDelete`.
    - `a failed or skipped removal never changes the deletion result`: `removeContact` resolves `'failed'`, and separately it rejects. In both cases the result is `{ status: 'deleted', … }` as before, and a `warn` log `user.account-deletion.contact-remove-failed` carries `{ accountId }`.
    - `blocked deletions never touch Resend`: in the existing `needs_reconnect` / `battery_saver_pending` cases, `removeContact` is not called.
  - Postgres: `deleteAccount returns the deleted user's email in contactEmails`, using the file's existing fixture pattern, with a user whose email is `tester@example.com` and a second user with a null email who gets `[]`.

- [ ] **Step 2: Run** `npx vitest run src/lib/account-deletion-service.test.ts`. Expected: FAIL. Run the postgres test with `npm run test:compact -- src/lib/account-deletion-postgres.test.ts` (it needs `COMPACT_HISTORY_TEST_SOCKET`; see `cmd/next-app/AGENTS.md`). Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In the repo, select `email` alongside `id` and return `contactEmails`.
  - In the service, after the commit succeeds, call `removeContact` for each address, catching per address.
  - Log as above, never the address.

- [ ] **Step 4: Run** both commands. Expected: PASS. Then run `npx vitest run src/lib/account-deletion` for every deletion test, then `tsc` and `eslint`.

- [ ] **Step 5: Commit** `feat(email): remove the Resend contact when an account is deleted`.

### Task 5: Test-send script, privacy page and docs

**Files:**
- Create: `cmd/next-app/scripts/send-test-email.ts`
- Modify: `cmd/next-app/src/app/privacy/page.tsx`, `cmd/next-app/src/app/privacy/page.test.tsx`
- Create: `docs/operations/email.md`
- Modify: `cmd/next-app/README.md` (environment variable list), `TODO.md` (manual steps), `AGENTS.md` References (one line linking `docs/operations/email.md`)

**Interfaces:**
- Consumes: `sendEmail` (Task 2).

- [ ] **Step 1: Write the failing privacy test** in `page.test.tsx`: `names Resend and the unsubscribe terms`. The rendered HTML contains `Resend` and `unsubscribe`.

- [ ] **Step 2: Run** `npx vitest run src/app/privacy`. Expected: FAIL.

- [ ] **Step 3: Privacy copy.** Add one paragraph after the hosting-providers paragraph (line ~38). It should say:
  - we send email through Resend: sign-in codes and account messages, and occasional announcements;
  - Resend processes the address and the message to deliver it;
  - every announcement has an unsubscribe link;
  - account messages such as sign-in codes are sent while you have an account.

  Follow `docs/voice-and-terms.md`. Run the test. Expected: PASS.

- [ ] **Step 4: Script.** `scripts/send-test-email.ts <to>` starts with `import './bootstrap-env'`, sends `{ category: 'test', subject: 'Grid Squirrel test email', text, html }`, and prints only the result status (and `retryAfter`). It exits 1 unless the status is `sent`. The doc comment matches the style of `scripts/register-tesla-partner.ts`: usage, the env vars it needs, and that outside production the address must be in `EMAIL_ALLOWLIST`.

- [ ] **Step 5: Docs.**
  - `docs/operations/email.md` (short runbook):
    - Sender and reply-to.
    - The four env vars and where each is set: `RESEND_API_KEY` sending-only in Production + Preview; `RESEND_CONTACTS_API_KEY` full access in Production only, plus Preview only while testing contacts; `RESEND_USERS_SEGMENT_ID` in Production + Preview; `EMAIL_ALLOWLIST` in Preview and local.
    - Why non-production uses an allowlist: the Dev DB holds real emails.
    - The free-tier caps and what `quota_exceeded` means.
    - How to run the test script.
    - That contacts only ever come from confirmed emails, and the "Product updates" topic holds the opt-out.
  - README: add the four variables to the env list.
  - `TODO.md`: replace nothing. Add under the step 2 section the manual steps:
    - create a Resend segment "Users" and set `RESEND_USERS_SEGMENT_ID`;
    - create a full-access key and set `RESEND_CONTACTS_API_KEY` (Production);
    - set `EMAIL_ALLOWLIST` on Preview;
    - run the test script against beta's env and confirm delivery, including Apple Mail.

- [ ] **Step 6: Verify the whole branch.** From `cmd/next-app`, run `npx tsc --noEmit`, `npm run lint` and `npx vitest run`. Expected: all pass. Run `npx tsx scripts/send-test-email.ts tester@example.com` with no `RESEND_API_KEY` and no allowlist. Expected: it prints `suppressed` and exits 1, which proves local can't send.

- [ ] **Step 7: Commit** `docs(email): runbook, privacy terms and test-send script`.

## Left for later pieces

- The sign-in code email (subject and body with the code, the `@gridsquirrel.app #123456` line) and the "try again after" screen: piece 3, using `SendEmailResult`.
- Calling `addContact` on confirmation and on email change, and carrying an unsubscribe across an email change: piece 3.
- Adding `tesla_email` to `contactEmails`: piece 3, with the column.
- The move announcement broadcast and loading contacts for it: piece 6.
