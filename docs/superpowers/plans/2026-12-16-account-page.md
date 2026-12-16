# One Account Page and Disconnect Tesla — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the accounts switch on, `/account` becomes the single account page (Account,
Security, Connections, Danger zone) and gains Disconnect Tesla. `/profile` stays unchanged while
the switch is off.

**Architecture:**
- Disconnect is one `UserRepo` statement that leaves the `User` row in the state a Tesla-side
  revoke already produces (no tokens, `auth_status = 'revoked'`, `tesla_refresh_state =
  'reconnect_required'`), plus a new `tesla_disconnected_at`. Existing code then handles the rest:
  the gate, cron, site failover (`SiteRepo.repairConnections`) and the outage trigger.
- The page is a server component that composes small section components under
  `src/components/account/`. A pure loader decides which of the three Tesla states to show.

**Tech Stack:** Next.js 16 App Router, TypeScript (no `any`), `pg`, Vitest and Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-16-account-page-design.md`

## Global Constraints

- All work is in `cmd/next-app`. Run commands from there.
- The switch is `accountsSignInEnabled()` (`@/lib/accounts/accounts-flag`). The new page and the
  disconnect route exist only when it is on; otherwise the route answers 404 and `/account` keeps
  its `notFound()`.
- `/profile` must behave exactly as today when the switch is off.
- Generate migrations with `npm run db:migration:create <name>`; never hand-name the file.
- Log fields are never PII: no user ID, email or Tesla subject. Hash account IDs the way
  `user-repo.ts` does (`sha256(id).slice(0,16)`) only if one is needed.
- Copy follows `docs/voice-and-terms.md`. Fixed strings:
  - Confirm: "Disconnect Tesla? Grid Squirrel stops updating your homes. Your history and
    settings stay, and reconnecting picks up where you left off."
  - Unreachable: "We couldn't reach Tesla."
  - Connect button: "Connect Tesla Powerwall".
- The public repo rule applies: test data uses `example.com` and placeholder IDs.
- Done means all of these pass:
  `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build`.
- Commit with `git -c commit.gpgsign=false commit`. Every commit ends with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **Disconnect during an in-flight token refresh.** The refresh must not write tokens back. The
  disconnect clears `tesla_refresh_attempt_id` and bumps `tesla_credential_generation`. Task 1
  tests that a save keyed by the old attempt ID updates nothing.
- **Disconnect clicked twice, or in two tabs.** The second call answers 409 and the UI treats it
  as done. Tested in Tasks 3 and 5.
- **A shared home whose pinned connection is the disconnected member.**
  `repairConnections` already moves the site when the old user has no `refresh_token` or
  `auth_status = 'revoked'` (`site-repo.ts:160-171`). The Task 1 test asserts the disconnected
  row matches that predicate.
- **Tesla `getUserInfo` throws or the client is null.** The page shows the "unreachable" state,
  never an error page. Tested in Task 4.
- **Reconnecting after a disconnect.** `upsertOnTeslaAuth` must clear `tesla_disconnected_at`, and
  the kept `tesla_subject` still refuses a different Tesla account (existing behaviour). Tested
  in Task 1.

---

### Task 1: Migration and `UserRepo.disconnectTesla`

**Files:**
- Create: `db-migrations/<generated>_user_tesla_disconnected_at.sql` (via
  `npm run db:migration:create user_tesla_disconnected_at`)
- Modify: `src/lib/user-repo.ts` (new method next to `signOutEverywhere`; `upsertOnTeslaAuth` SET
  list)
- Modify: `src/lib/db-types.ts` (`User.tesla_disconnected_at: Date | null`)
- Test: `src/lib/user-repo-disconnect.postgres.test.ts` (follow the
  `account-deletion-postgres.test.ts` pattern: private schema, minimal `"User"` table holding
  only the columns used, `describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)`)

**Interfaces:**
- Produces: `UserRepo.disconnectTesla(userId: string): Promise<'disconnected' | 'already_disconnected'>`

- [ ] **Step 1: Generate the migration.** Contents:
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS tesla_disconnected_at timestamptz;`
- [ ] **Step 2: Write the failing tests**

```ts
it('clears the credentials and leaves the row in the revoked state', async () => {
    // seed: refresh_token 'enc', refresh_token_fp 'fp', access_token 'enc', auth_status 'active',
    // tesla_refresh_state 'in_flight', tesla_refresh_attempt_id 'attempt-1', is_refreshing 1,
    // refresh_lock_expires 999, tesla_credential_generation 3, tesla_subject 'sub-1'
    expect(await new UserRepo().disconnectTesla('user-1')).toBe('disconnected');
    const row = (await pool.query('SELECT * FROM "User" WHERE id = $1', ['user-1'])).rows[0];
    expect(row).toMatchObject({ access_token: null, refresh_token: null, refresh_token_fp: null,
        auth_status: 'revoked', tesla_refresh_state: 'reconnect_required', tesla_refresh_attempt_id: null,
        is_refreshing: 0, tesla_credential_generation: 4, tesla_subject: 'sub-1' });
    expect(Number(row.refresh_lock_expires)).toBe(0);
    expect(row.tesla_disconnected_at).toBeInstanceOf(Date);
});

it('an in-flight refresh keyed by the old attempt id can no longer save', async () => {
    await new UserRepo().disconnectTesla('user-1');
    const saved = await pool.query(`UPDATE "User" SET refresh_token = 'new' WHERE id = $1 AND tesla_refresh_attempt_id = $2`, ['user-1', 'attempt-1']);
    expect(saved.rowCount).toBe(0);
});

it('answers already_disconnected and changes nothing when there are no tokens', async () => {
    await new UserRepo().disconnectTesla('user-1');
    const before = (await pool.query('SELECT tesla_disconnected_at, tesla_credential_generation FROM "User" WHERE id = $1', ['user-1'])).rows[0];
    expect(await new UserRepo().disconnectTesla('user-1')).toBe('already_disconnected');
    expect((await pool.query('SELECT tesla_disconnected_at, tesla_credential_generation FROM "User" WHERE id = $1', ['user-1'])).rows[0]).toEqual(before);
});

it('matches the predicate repairConnections uses to move a shared site', async () => {
    await new UserRepo().disconnectTesla('user-1');
    const { rows } = await pool.query(`SELECT (refresh_token IS NULL OR auth_status = 'revoked') AS movable FROM "User" WHERE id = $1`, ['user-1']);
    expect(rows[0].movable).toBe(true);
});

it('a later Tesla sign-in with the same subject clears tesla_disconnected_at', async () => {
    await new UserRepo().disconnectTesla('user-1');
    expect(await new UserRepo().upsertOnTeslaAuth({ userId: 'user-1', teslaEmail: null, accessToken: 'a', refreshToken: 'r',
        tokenExpiresAt: 1, teslaSubject: 'sub-1', connectionClient: 'tesla:gridsquirrel' })).toBe('saved');
    expect((await pool.query('SELECT tesla_disconnected_at FROM "User" WHERE id = $1', ['user-1'])).rows[0].tesla_disconnected_at).toBeNull();
});
```

  `upsertOnTeslaAuth` needs `TOKEN_ENCRYPTION_KEY`-style env for `encryptToken`. Stub it the way
  existing tests that call `encryptToken` do. Add the columns that `upsertOnTeslaAuth` touches to
  the minimal table.
- [ ] **Step 3: Run and see them fail.**
  `npm run test:compact -- src/lib/user-repo-disconnect.postgres.test.ts` fails with
  "disconnectTesla is not a function".
- [ ] **Step 4: Implement.**
  - `disconnectTesla` is one `UPDATE "User" SET …` with
    `WHERE id = $1 AND (refresh_token IS NOT NULL OR access_token IS NOT NULL)`. It returns
    `'disconnected'` when `rowCount === 1`, otherwise `'already_disconnected'`.
  - It sets the fields asserted in the tests, plus `tesla_disconnected_at = now()`.
  - It doesn't touch `is_active`, `tesla_subject` or `connection_client`.
  - In `upsertOnTeslaAuth`'s `DO UPDATE SET`, add `tesla_disconnected_at = NULL`.
- [ ] **Step 5: Run and see them pass**, then run `npx vitest run src/lib/user-repo` (the mocked
  unit tests still pass).
- [ ] **Step 6: Commit:** `feat(accounts): disconnect Tesla in the user repo`

### Task 2: Tesla revoke link helper, used by account deletion

**Files:**
- Create: `src/lib/tesla-revoke-url.ts`
- Test: `src/lib/tesla-revoke-url.test.ts`
- Modify: `src/app/account-delete/done/page.tsx` and its `page.test.tsx`
- Modify: `src/app/account-delete/page.tsx`, to pass the account's app to the form
- Modify: `src/components/account/AccountDeleteForm.tsx`
- Modify: `TODO.md`, to remove the entry about `PUBLIC_TESLA_OAUTH_CLIENT_ID` (line 32)

**Interfaces:**
- Produces: `teslaRevokeConsentUrl(app: TeslaAppId, backPath: string): string | null`. The client ID
  comes from `teslaAppClientId(app)`. It returns null when that is unset, otherwise
  `https://auth.tesla.com/user/revoke/consent?revoke_client_id=<id>&back_url=<getAppBaseUrl()+backPath>`.
- Produces: `AccountDeleteForm` gains a prop `teslaApp?: TeslaAppId`. On success it goes to
  `/account-delete/done?app=<encoded teslaApp>`, or plain `/account-delete/done` when the prop is
  missing.

- [ ] **Step 1: Write the failing tests**
  - `teslaRevokeConsentUrl('tesla:gridsquirrel', '/account')` uses the gridsquirrel client ID env
    and back_url `<base>/account`.
  - The function returns null when that app's client ID is unset.
  - In `done/page.test.tsx`, `?app=tesla:gridsquirrel` links with the gridsquirrel client ID.
  - A missing or unknown `app` falls back to `consentTeslaApp()`.
  - In `AccountDeleteForm`, success calls `window.location.replace` with
    `/account-delete/done?app=tesla%3Agridsquirrel` when the prop is set.
- [ ] **Step 2: Run them and see them fail:**
  `npx vitest run src/lib/tesla-revoke-url.test.ts src/app/account-delete src/components/account`
- [ ] **Step 3: Implement.**
  - The done page parses `app` with `parseTeslaAppId` and falls back to `consentTeslaApp()`.
  - The delete page passes `user.connection_client` through `parseTeslaAppId`.
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Commit:** `fix(accounts): Tesla revoke link uses the account's own app`

### Task 3: `POST /api/account/tesla/disconnect`

**Files:**
- Create: `src/app/api/account/tesla/disconnect/route.ts`
- Test: `src/app/api/account/tesla/disconnect/route.test.ts` (mock `UserRepo`, `getCurrentUser`
  and `logEvent`, in the style of `passkey-offer-seen/route.test.ts`)

**Interfaces:**
- Consumes: `UserRepo.disconnectTesla` (Task 1).
- Produces: answers 204 when disconnected, 409 `{ error: 'already_disconnected' }`, 401
  `{ error: 'unauthorized' }`, 403 `{ error: 'forbidden' }` for cross-origin, and 404 when the
  switch is off. Wrapped in `observeRoute('/api/account/tesla/disconnect', …)`.

- [ ] **Step 1: Write the failing tests**
  - switch off answers 404;
  - cross-origin `origin: https://evil.example.net` answers 403 and never calls the repo;
  - no user answers 401;
  - `'disconnected'` answers 204 and logs `account.tesla.disconnect` with
    `{ outcome: 'disconnected' }`;
  - `'already_disconnected'` answers 409 and logs `outcome: 'already_disconnected'`;
  - a repo throw answers 500 and logs at `error` with `outcome: 'failed'`;
  - no logged field contains the user ID.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Check the switch, then `isCrossOriginRequest`, then the user.
  Responses use `json` from `@/lib/accounts/passkey-http`. Call `flushLogEvents()` after
  logging.
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Commit:** `feat(accounts): disconnect Tesla route`

### Task 4: Tesla connection loader

**Files:**
- Create: `src/lib/accounts/tesla-connection-view.ts`
- Test: `src/lib/accounts/tesla-connection-view.test.ts`

**Interfaces:**
- Produces:

```ts
export type TeslaConnectionView =
    | { state: 'connected'; fullName: string | null; email: string | null; photoUrl: string | null; app: TeslaAppId }
    | { state: 'unreachable' }
    | { state: 'not_connected' };
export async function loadTeslaConnection(userId: string, deps?: {
    gateState?: (id: string) => ReturnType<UserRepo['getGateState']>;
    client?: (id: string) => ReturnType<typeof createTeslaClientForUser>;
    connectionClient?: (id: string) => Promise<TeslaAppId>;
}): Promise<TeslaConnectionView>;
```

- [ ] **Step 1: Write the failing tests**
  - A null gate state, or `has_refresh_token: false`, gives `not_connected`.
  - `requiresTeslaReconnect` true gives `unreachable`.
  - A client that is null, or whose `getUserInfo` rejects, gives `unreachable`.
  - Success gives `connected` with `full_name`, `email` and `profile_image_url` mapped, plus
    the app.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - The defaults call `new UserRepo().getGateState`, `createTeslaClientForUser`, and
    `parseTeslaAppId(user.connection_client) ?? LEGACY_TESLA_APP` (via `getById`).
  - Log a `getUserInfo` failure as `warn` `account.tesla.profile_failed`, with
    `errorFields(error)` only.
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Commit:** `feat(accounts): load the account's Tesla connection state`

### Task 5: `TeslaDisconnect` client component

**Files:**
- Create: `src/components/account/TeslaDisconnect.tsx`
- Test: `src/components/account/TeslaDisconnect.test.tsx`

**Interfaces:**
- Produces: `TeslaDisconnect({ revokeUrl }: { revokeUrl: string | null })`. It works in two steps,
  like `SignOutEverywherePanel`: a "Disconnect" outline button opens the confirm copy (Global
  Constraints), then "Cancel" or a danger "Disconnect Tesla" button.
- On 204 or 409 it shows "Tesla disconnected." plus, when `revokeUrl` is set, a link "Also remove
  Grid Squirrel's access in your Tesla account" to `revokeUrl`. It also calls `router.refresh()`.
- Anything else shows "We couldn't disconnect Tesla. Try again." and leaves the button enabled.

- [ ] **Step 1: Write the failing tests**
  - The first click shows the confirm copy and makes no fetch.
  - Confirm POSTs to `/api/account/tesla/disconnect` once, even when double-clicked.
  - A 204 shows "Tesla disconnected." and the revoke link, and calls refresh.
  - A 409 behaves like 204.
  - A 500 or a rejected fetch shows the error text, and the button can be pressed again.
  - A null `revokeUrl` renders no link.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and see them pass.**
- [ ] **Step 5: Commit:** `feat(accounts): Disconnect Tesla control`

### Task 6: The combined `/account` page, `/profile` redirect and header label

**Files:**
- Modify: `src/app/account/page.tsx` and `page.test.tsx`
- Create: `src/components/account/AccountSections.tsx`. It holds `AccountDetailsSection`,
  `SecuritySection`, `TeslaConnectionSection` and `DangerZoneSection`, all server-renderable,
  with props only and no fetching.
- Modify: `src/app/profile/page.tsx` and `page.test.tsx`
- Modify: `src/components/GlobalHeader.tsx` (lines 183 and 242). Change the `title`, `aria-label`
  and visible label to "Account". The `href` stays `/profile`, which redirects when the switch is
  on. That is my call: the header is a client component and can't read the switch.

**Interfaces:**
- Consumes: `loadTeslaConnection` (Task 4), `TeslaDisconnect` (Task 5),
  `teslaRevokeConsentUrl(app, '/account')` (Task 2), and the existing `SignOutEverywhere`,
  `EmailSignInForm`, `PasskeyList`, `readConnectNotice` and `isUserAdmin`.

Page order and contents, all switch-on:
1. Header "Account". Metadata title is `Account | ${BRAND_NAME}`.
2. **Account:**
   - sign-in email, with the existing change or confirm `EmailSignInForm` block;
   - Member since: the `created_at` formatting from `/profile`;
   - User ID;
   - for admins, an "Admin dashboard" link to `/admin`.
3. **Security:**
   - Passkeys: the existing block, shown only when passkeys are available on the host;
   - Sign out: the existing form, with the hint "Signs out this browser only.";
   - `<SignOutEverywhere />`.
4. **Connections:**
   - the existing connect notice alert;
   - Tesla, by state:
     - `connected`: photo or initial, name and Tesla email, a "Reconnect" link to
       `/login?callback=%2Faccount`, and `<TeslaDisconnect revokeUrl=… />`;
     - `unreachable`: "We couldn't reach Tesla." and "Reconnect" (same link);
     - `not_connected`: "Connect Tesla Powerwall" (same link).
5. **Danger zone:** the "Delete account…" link to `/account-delete`.

There is no redirect for users with no sites. `/profile`: when `accountsSignInEnabled()` is on,
the first line is `redirect('/account')`. Otherwise nothing changes.

- [ ] **Step 1: Write the failing tests**, mocking as the current `account/page.test.tsx` does:
  - The section headings render in order: Account, Security, Connections, Danger zone.
  - The "Sign-in and email" card is gone.
  - Each Tesla state renders its own controls:
    - `connected` shows Disconnect and Reconnect;
    - `unreachable` shows the copy and Reconnect, with no Disconnect;
    - `not_connected` shows "Connect Tesla Powerwall" only.
  - The admin link shows only for admins.
  - A user with no sites still gets the page (`getDefaultSiteId` resolving null makes no
    redirect).
  - With the switch off, `/account` still calls `notFound()`.
  - `/profile` with the switch on redirects to `/account`.
  - `/profile` with the switch off renders the existing "User Profile" page, as the current tests
    already cover.
- [ ] **Step 2: Run them and see them fail:**
  `npx vitest run src/app/account src/app/profile src/components/account`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and see them pass**, then run
  `npx vitest run src/components/GlobalHeader` and fix any label assertions.
- [ ] **Step 5: Commit:** `feat(accounts): one account page with Security, Connections and Danger zone`

### Task 7: Docs, TODO and full verify

**Files:**
- Modify: `Authentication.md`. Cover:
  - Disconnect: what it clears, what it keeps, and the gate answer `tesla-reconnect` afterwards;
  - the sign-out scopes: Sign out is this browser only; Sign out everywhere covers every
    browser, the app on its next foreground, and connected apps.
- Modify: `src/app/privacy/page.tsx`. Add a sentence on Disconnect Tesla: it removes Grid
  Squirrel's stored Tesla access and keeps your homes' history until you delete your account.
- Modify: `TODO.md`. Add two entries:
  - The retention purge for disconnected or revoked Tesla accounts, keyed on
    `tesla_disconnected_at` and, for older revokes, `auth_status = 'revoked'` with
    `auth_lost_at`. Policy and period to be decided.
  - Under the piece-6 launch list: delete `/profile`, point `GlobalHeader` at `/account`, and
    make the redirect permanent.
- Modify: `src/lib/accounts/README.md` and `src/components/account/` README if one exists. Note
  the new files.

- [ ] **Step 1: Make the doc edits.**
- [ ] **Step 2: Run the full check:**
  `npm run lint && npm run typecheck && npx vitest run && npm run test:compact && npm run build`.
  Expect everything to pass and no warnings.
- [ ] **Step 3: Commit:** `docs(accounts): Disconnect Tesla, sign-out scopes and retention TODO`
- [ ] **Step 4: After merge, operator step (not code).** Create an Axiom monitor on
  `account.tesla.disconnect` where `outcome == 'failed'`, alerting when the count is above 0 in
  1 hour. Operator first check: the `User` row's `tesla_refresh_state`, `auth_status` and
  `tesla_disconnected_at`.
