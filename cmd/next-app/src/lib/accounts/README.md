# Accounts (`src/lib/accounts`)

Server-side account management and sign-in. The sign-in flow and its rules are in
[`Authentication.md`](../../../../../Authentication.md).

- [Session validation](validate-session.ts) checks the signed cookie, individual revocation and account state for both request helpers and SiteService. Refresh shares the account checks in [auth-jwt](../auth-jwt.ts).
- [Session state](session-state.ts) handles active status, roles, session versions and sign-out everywhere. [Profile](profile.ts) reads account details without decrypting Tesla credentials.
- [Tesla disconnection](disconnect-tesla.ts) locks the account and checks Battery Saver in the same transaction. [Connection status](connection-status.ts) records checks, regional hosts and outage recovery.
- [Account lookup](account-lookup.ts) keeps confirmed sign-in email, Tesla email and Tesla subject queries separate. Gate and connection checks share a credential-free projection.
- [Directory](directory.ts) groups sites by account for verification and formats shared-home member labels. Membership listings do not grant access.
- [Tesla login](tesla-login.ts) owns subject binding and the locked first login for invited members.
  [Grant queries](../tesla-grant-queries.ts) select the credentials for an account, site or pinned member.
  Login and [token renewal](../tesla-token-repo.ts) share [credential storage](../tesla-credential-storage.ts)
  so both write the encrypted pair and refresh fingerprint together.
- `tesla-connection-view.ts` loads the Tesla profile for `/account` only when the connection can be used.
  It saves the display name for shared-home member lists when the profile has one.
  `AccountSections.tsx` shows Connect, Reconnect or the profile with `TeslaDisconnect.tsx`.
  Disconnect and account deletion share [the Tesla revoke link helper](../tesla-revoke-url.ts).
- `account-for-email.ts`: resolves a confirmed address to its owner, a matching Tesla account
  or a new account. It locks a Tesla match before checking activity and confirming the address.
  An inactive match blocks creation of another account. `confirmEmailForAccount` (email change and the
  gate's confirm step) refuses another unclaimed account's Tesla email (`tesla_email_of_other_account`)
  and, with the switch on, folds an empty account that holds the address into the signed-in one
  (only when that has no confirmed email); otherwise `email_in_use`.
- `email-challenge-secrets.ts`: draws the link token (32 random bytes, base64url) and the six-digit
  code, and computes the keyed hash (HMAC-SHA256 of `email-challenge:<challengeId>:<secret>`, keyed with `AUTH_SECRET`)
  that is stored in place of either secret.
- `email-challenge-repo.ts`: creates and consumes `"EmailChallenge"` rows. A consume is one conditional
  `UPDATE`, so a challenge can be used once even when two requests race. The fifth wrong code
  returns `too_many_attempts`. Email changes lock the account during creation so only the latest
  pending change remains valid. Sign-in requests are independent.
  Creating a challenge also deletes challenges and `"AuthRateLimit"` rows older than a day.
  The update and status lookup both match purpose and account ID. A different account or purpose
  reads as `unknown` and leaves the challenge and attempt count untouched.
- `parse-challenge-proof.ts`: reads `{ challengeId, code? | token? }` from a verify request body; shared by
  `/api/auth/email/verify` and `/api/account/email/verify`.
- `session-carryover-repo.ts`: creates and claims `"SessionCarryover"` rows, the 60-second single-use codes
  that carry a signed-in session to the new host. Only SHA-256 hashes of the code and nonce are stored.
  A claim is one conditional `UPDATE`; when it matches nothing, a second read returns `used`, `expired` or `unknown`.
  Creating a code also drops rows that expired more than a day ago. The table is in
  `db-migrations/20261215134634_session_carryover.sql` (RLS on, no policy, `service_role` only).
- `mobile-connect-ticket-repo.ts`: creates, peeks (`peekMobileConnectTicket`, read-only, used by `/login`) and claims `"MobileConnectTicket"` rows, the 10-minute single-use tickets
  that let the signed-in iOS app connect Tesla to its account. Only the SHA-256 of the ticket is stored; a claim is one
  conditional `UPDATE` and returns the owning user, version and session identity, or `used`, `expired`, `unknown` or
  `stale_session`. The ticket and handoff store the session id and start time added by
  `db-migrations/20261216060155_mobile_connect_session_identity.sql`. Creating a ticket
  drops the account's earlier unconsumed tickets and up to 100 rows that expired more than a day ago. The table is in `db-migrations/20261215184628_mobile_connect_ticket.sql`
  (RLS on, no policy, `service_role` only) and `sanitize-dev-copy.sql` clears it on the dev copy.
- `carry-over.ts`: shared pieces of the old-host to new-host session carry-over: the `carryover_nonce` cookie
  (name, `/carry-over` path, 120 seconds), `carryoverNext` (a `safeCallbackPath` capped at 3072 characters,
  else `/`) and `carryoverRedirect` (a redirect with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`).
  The routes are `src/app/carry-over/{start,issue,finish}`; the flow is in `Authentication.md` "Domain move and carry-over".

- `account-email-origin.ts` shares [origin validation](../app-origin.ts) with domain moves and requires an HTTPS `NEXT_PUBLIC_APP_URL` for deployed account links.
  Local development can use the request origin.
- `sign-in-email.ts`: builds the sign-in or confirmation email (subject, plain text with the code
  sentence first and the `@<host> #<code>` autofill line last, and matching HTML) and the notice sent to
  the old address on an email change. The notice never names the new address.
- `provider-connect.ts`: pure decision for connecting a Tesla login to the signed-in account
  (`decideProviderConnect`: same, fold, or refuse with a reason), `maskEmail` (`j•••@example.com`) and the
  refusal copy (`connectRefusalMessage`). No DB or framework imports. A signed-in inactive account throws.
- `accounts-flag.ts`: `accountsSignInEnabled()`, true only when `ACCOUNTS_SIGN_IN` is `on`; read on every call.
  When off, `/api/auth/email/*` answer 404.
- [Email requests](email-request.ts) share origin checks and response headers. [Start](start-email-request.ts) chooses the callback cookie by purpose. [Verification](verify-email-request.ts) limits attempts before parsing proof. Routes own session checks and account changes.
- `email-sign-in-service.ts`: `startEmailChallenge` validates the address, checks the per-IP and then
  per-address send limits (IP first, so one IP cannot spend a victim address's budget past its own
  quota), creates the challenge and sends the email. A suppressed or failed send still reports
  `sent`. An email-change link carries `&p=change`.

Passkeys (WebAuthn, via `@simplewebauthn/server`):

- `webauthn-config.ts`: `webauthnRelyingParty()` (from `WEBAUTHN_RP_ID`; null when unset) and
  `passkeysAvailableForHost(host)` and `passkeysAvailable(request)`: switch on, RP set and the `Host` (port stripped) equal to the RP ID. Routes use the second; pages pass `headers().get('host')` to the first and hand the boolean to client components.
  Other hosts get 404. Beta can register credentials only for its own configured host.
- `passkey-repo.ts`: `"Passkey"` and `"WebAuthnChallenge"` rows. Public keys are bytea and counters bigint in
  the table, `Uint8Array` and `number` at this boundary. A challenge is consumed by one conditional `UPDATE`
  (single use, five minutes) and is bound to its purpose and, for registration, the account.
  Registration and email confirmation recheck the authorizing session version under the account lock.
  This blocks writes revoked after challenge consumption. Registration counts credentials under that lock. Sign-in updates the last use only
  when the credential ID, account and public key still match and the counter advances or remains zero.
  Only distinct, known transport hints are stored and returned.
  `"User".webauthn_user_handle` is 32 random bytes drawn on first registration, never the user id.
- `passkey-service.ts`: registration and sign-in ceremonies. Sign-in failures (unknown credential, bad
  challenge, bad signature, unusable account) all return `failed`. The reason stays in server logs.
  Successful registration triggers a best-effort alert to the confirmed email address.
  An account that is inactive or has no confirmed email gets no session.
- `passkey-http.ts`: the `webauthn_challenge` cookie, `webauthn_auto_challenge` for automatic web prompts and four bounded `webauthn_autofill_*` cookies for concurrent tabs (challenge id, httpOnly, five minutes) and the shared
  JSON answers for the passkey routes under `/api/account/passkeys` and `/api/auth/passkey`.

The email-challenge table is defined in `cmd/next-app/db-migrations/20261214191107_email_sign_in_challenge.sql`
and the passkey tables in `20261214194121_passkeys.sql`. Both have RLS enabled with no policy, so only
`service_role` can reach them.
- `passkey-preference.ts` tracks the one-shot browser prompt separately from the enrollment offer.
- `passkey-offer-cookie.ts`: the `passkey_offer_seen` cookie name and 365-day lifetime. A UI preference (not httpOnly): set by `POST /api/account/passkey-offer-seen` when the offer is answered. `/api/auth/email/verify` returns `next: /account/passkey-offer?next=<callback>` only when passkeys are available for the host, the cookie is absent and the account has none.
- `email-callback-cookie.ts`: the 15-minute httpOnly cookies that remember a safe callback path across the emailed link, which carries none: `email_callback` for sign-in (`/api/auth/email/start` → `/verify`) and `email_change_callback` for an email change such as the email-unconfirmed gate (`/api/account/email` → `/verify`, where a callback in the body wins).
- `connect-notice-cookie.ts`: the `connect_notice` cookie (httpOnly, sameSite lax, path `/`, 120 seconds) the Tesla callback sets on refusal or after issuing a successful web connection session returning to `/account`; `/account` reads it (without clearing it) and shows the message; a new session or sign-out clears it. A success notice only appears with a live Tesla profile. A crossed-out battery offers help only when Tesla returned a product list without energy products. The notice carries no home details. `secure` follows `isSecureRequest(request)`. It holds a reason and, for `owned_by_confirmed_account`, the masked address only; never a full address, and nothing goes in a URL or log. The cookie is unsigned, so `readConnectNotice` keeps a masked address only in `maskEmail`'s shape and only for that reason.
- `account-fold.ts`: `getConnectAccountSummary(userId)` returns the `ConnectAccountSummary` (active, confirmed email, and empty: no Tesla login, no admin role and no rows owned or created in `HomeMembership`, `HomeMembershipRemoval`, `SiteMember`, `Site`, `OAuthGrant`, `TrmnlInstallation`, `SiteCalendarSubscription` or `BatteryHoldActivity`; the list is `ACCOUNT_OWNERSHIP_COLUMNS`, and `account-fold.test.ts` checks each table and column still exists in the migrations).
- `account-fold.ts`: `foldEmptyAccount({ from, into })` moves an empty email account's email, confirmation, WebAuthn handle and passkeys onto an unclaimed active account and deletes it, in one transaction that locks both rows in id order and rechecks everything. The caller passes the session version it acts for (`expectedIntoSessionVersion` for an email confirmation, `expectedFromSessionVersion` for a Tesla connect) and, for an email confirmation, `expectedFromEmail`; all are checked under the lock. A refusal (`not_empty`, `claimed`, `inactive`, `missing`, `stale_session`, `email_changed`) changes nothing.
