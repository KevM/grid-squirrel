# Accounts piece 4a: the gate, connecting Tesla to an account, OAuth sign-in

Status: design, awaiting approval (2026-12-15). Part of step 2 of the Grid Squirrel rebrand.
Parent spec: `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md` ("The gate",
"Matching existing users", "Pieces" item 4). Piece 3 (PR #629) shipped email/passkey sign-in.

## Intent

The account is the hub: a confirmed email the person signs in with. A Tesla login is a
spoke the account connects. Piece 4a makes every signed-in web page require both (the gate),
lets an email-first account connect Tesla, folds an empty email-first account into the
existing account a Tesla login identifies, and moves `/oauth/authorize` to the account
sign-in. Everything ships behind `ACCOUNTS_SIGN_IN` (off in production).

Piece 4b (separate PR) covers the old-domain carry-over and the TRMNL "Confirm your email"
screen; both need a second host serving the app, which only exists near launch.

## Goals

- With the switch on, a web page that needs an account runs only when the account has a
  confirmed email and a working Tesla connection; otherwise it shows the right gate screen.
- Email always comes first. The passkey offer stays where piece 3 put it, right after the
  emailed sign-in (once). Tesla comes after email, whenever the person gets to it.
- An email-first account can connect Tesla and keeps its confirmed email.
- An existing (pre-gate) user who signs in with an address that matches nothing still ends
  up in their own account once they connect Tesla, not in a second, empty one.
- An existing user already signed in by Tesla confirms an email without a Tesla trip.

## Non-goals

- Gating API routes, the iOS app or widgets (piece 5 does iOS with its new sign-in).
  Mobile Tesla login (`mobile_challenge`) is untouched.
- The old-domain carry-over and TRMNL pause (piece 4b).
- More than one account per Tesla login (see "One account per Tesla login").
- Merging two accounts that both hold data.

## Anti-goals

- An existing user ending up with a second, empty account, or losing data.
- A refused connect leaving a new orphan account (with tokens or memberships) behind.
- Changing the cross-instance Tesla claim pattern or the subject-binding rules in
  `Authentication.md` "Email uniqueness".
- Behaviour changes in production while the switch is off.

## Constraints

- Switch: `accountsSignInEnabled()` (`ACCOUNTS_SIGN_IN === 'on'`) controls the gate too; no
  second switch (user decision, 2026-12-15). Off = today's behaviour exactly.
- `resolveReauthReason()` / `SignInRequired` stay the one gate mechanism (parent spec).
- "Working Tesla connection" means today's DB-derived check (`getTeslaConnectionState` +
  `requiresTeslaReconnect`), never a live Tesla call per page.
- Copy follows `docs/voice-and-terms.md`; logging via `logEvent` with
  `accountFingerprint`, never an address.
- Public repo: `@example.com` in tests and docs.

## One account per Tesla login (user decision, 2026-12-15)

Tesla tokens live on `User`, `idx_user_tesla_subject` allows one account per Tesla subject,
and `SiteMember.tesla_energy_site_id` is globally unique. So a Tesla login stays attached to
exactly one account. People sharing a home use separate Tesla logins (Tesla's own invite),
which already land on one `Site` through `tesla_hardware_id`.

This is a Tesla-only, temporary limit. Future providers (Enphase, FranklinWH) must not be
one-account-per-login: before adding one, build a provider connection table that several
accounts can link to, with memberships through it. Record this in `DesignDecisions.md` and
add a `TODO.md` entry. The connect logic in this piece sits behind a provider-neutral
function so that table can slot in later.

## Approaches considered

PR shape:
1. **Two PRs, 4a then 4b (chosen).** 4a is the identity core and can be fully tested on beta;
   4b depends on a second host.
2. One PR. Very large, and half of it can't be properly tried before launch.
3. Three PRs (gate / connect / rest). The gate is useless without connect, so beta would
   test half a flow.

Connecting Tesla to the signed-in account:
1. **Resolve the Tesla login exactly as today, then apply hub rules afterwards (chosen).**
   `handleTeslaCallback` keeps deciding which account the Tesla login belongs to (bound
   subject, adoptable `tesla_email`, else a new subject-keyed account). A new step in the
   callback route compares that account with the signed-in one and attaches, folds or
   refuses. The load-bearing claim/binding code is untouched.
2. Teach `handleTeslaCallback` a target account so a new Tesla login is written straight
   onto the email account. Avoids a fold for brand-new users, but threads a second identity
   through the most delicate code in the app. Rejected.
3. Separate provider-connection table now. The right long-term shape (see above) but
   reworks the token layer; deferred by the user.

## Design

### Gate reasons

`ReauthReason` gains two values; `resolveReauthReason` checks in this order:

1. `signed-out`, `session-expired` (unchanged).
2. **`email-unconfirmed`** (new, switch on only): the account has no confirmed email
   (`email_verified_at` null).
3. **`tesla-connect`** (new, switch on only): the account has never had a Tesla connection
   (no `tesla_subject` and no refresh token). Today's code calls this `tesla-reconnect`.
4. `tesla-reconnect` (unchanged meaning: had one, now broken).

Options: `requireTesla: false` skips 3–4 (unchanged). New `requireEmail: false` skips 2; used
only by `/account` (where the email is confirmed) and `/account-delete` (anyone can delete).
Pages that call the function today get the new reasons automatically. With the switch off
the function returns exactly what it does today.

### Gate screens (`SignInRequired`)

- `signed-out` / `session-expired`, switch on: email sign-in is the primary action; "Sign in
  with Tesla" is no longer offered on the web (the parent spec's non-goal: Tesla is not an
  account sign-in). Signed-out `/login` visits on the web redirect to `/sign-in` with the
  callback, except the mobile flow and `/account-delete`'s callback (*my call*: deleting an
  account must stay reachable for a Tesla-only user who never confirms an email). No other
  exceptions: TRMNL install/manage and `/continue` QR flows go email-first on beta too,
  which is the launch behaviour (*my call*; 4b only adds the TRMNL screen pause).
- `/api/auth/status` (drives the in-page auth overlay, `auth-required-client.ts`) reports the
  new reasons with their own codes, `EMAIL_CONFIRMATION_REQUIRED` and
  `TESLA_CONNECTION_REQUIRED` with `reason: 'tesla-connect'`, and the overlay links to the
  matching gate screen instead of "Reconnect Tesla" (*my call*). Other API routes are not
  gated.
- `email-unconfirmed`: "Confirm your email" with the address field pre-filled from
  `tesla_email` when known. Uses piece 3's email-change flow (which already covers a first
  confirmation). On success, continue to the callback, which re-runs the gate.
- `tesla-connect`: "Connect Tesla", explains why, button to `/login?callback=…`.
- `tesla-reconnect`: unchanged copy.
- Passkey offer: unchanged from piece 3, shown right after the emailed sign-in, before the
  Tesla step (user decision, 2026-12-15). The Tesla step is an off-site trip that can be
  abandoned; a passkey made first means the person can come back without another email.

### Connecting Tesla to the signed-in account

In `/auth/tesla-callback` (web path, switch on, a valid session for account **H**), after
`handleTeslaCallback` returns success for Tesla account **L**:

- **L = H**: connect or reconnect. Done.
- **L ≠ H, H is empty and L is unclaimed** → **fold H into L**, then issue the session for L.
  - *Empty* H: no Tesla subject, no refresh token, no site memberships, no integration
    credentials, OAuth grants, TRMNL installations or calendar data. In practice, an account
    created at the email step: it holds only its confirmed email, passkeys and challenges.
  - *Unclaimed* L: no confirmed email. That covers a pre-gate account and the account
    `handleTeslaCallback` just created for a brand-new Tesla login.
  - The fold, in one transaction with H and L locked: clear H's email, move
    `email`/`email_verified_at`, `webauthn_user_handle` and passkeys onto L, delete H. (L is
    unclaimed, so it has no passkeys or handle of its own; the handle must move with the
    passkeys or authenticators that store it would name a deleted account.) A concurrent fold or
    confirmation that changed either row aborts it (fail closed, log).
- **L ≠ H, L already has a confirmed email** → refuse. H stays signed in, unchanged. Show:
  "This Tesla account is already connected to j•••@example.com. Sign in with that email, or
  have the owner invite you in the Tesla app." (masked address: first character, then
  bullets, then the domain).
- **L ≠ H, H is not empty** (H holds its own Tesla login or data) → refuse: "Your account is
  already connected to a different Tesla account."
- **L inactive** → refuse, H stays signed in, no fold: "This Tesla account's Grid Squirrel
  account is closed. Contact support to reopen it." (*my call*: fail closed; there is no
  inactive branch in the callback today, so this is new.)
- **A refused connect must leave nothing new behind (my call on how).** The only refusal that
  can meet a brand-new Tesla login is "H is not empty" (an empty H folds instead). So when H
  is not empty, the route passes a narrow `createAccount: false` option to
  `handleTeslaCallback`: at its existing `accountExists` check, a login with no existing
  account returns a new `no-account` status before anything is written (no `User`, `Site`,
  membership, import or onboarding resume). This is the one change inside
  `handleTeslaCallback`; the claim and binding code are untouched. A Postgres test proves no
  rows are created.
- **Order in the route (my call).** The connect decision runs before today's zero-site
  check. H is never signed out by a connect: on refusal or on `no-energy-products` (nothing
  stored), H keeps its session and sees the message. After a fold, or L = H, the session is
  issued for the resulting account even with zero sites, and the gate/`/no-sites` page takes
  it from there. An L with zero sites (an existing user who lost every product) can still be
  folded into; it is still their account.
- `/no-sites` with the switch on: it no longer deletes the session of a signed-in account,
  and its "Sign in with another Tesla account" link becomes "Connect a different Tesla
  account" for an empty account (*my call*).

Put the decision in a pure, provider-neutral function (inputs: signed-in account summary,
resolved provider account summary; output: `same | fold | refuse(reason)`) plus a repo
function that performs the fold. The route only wires them.

### Confirming an email that another empty account holds

An existing user signed in by Tesla (account L, unclaimed) who confirms an address already
confirmed by an empty email-first account H (they signed in by email earlier, before
connecting Tesla): the confirmation proves the inbox, the session proves Tesla, so fold H
into L by the same rule. If H is not empty, keep piece 3's `email_in_use` refusal.

### Confirming another account's Tesla email (user decision, 2026-12-15: refuse)

Confirming an address (gate confirmation or email change) is refused when it equals the
`tesla_email` of a different, active account that has no confirmed email: "That email
belongs to another Grid Squirrel account. Use a different email, or sign in with this one to
use that account." That account stays claimable by its own email match. The cost, accepted:
two people with two Tesla logins who share one inbox confirm different addresses.

Both folds use the same repo function and the same emptiness and unclaimed checks, and
refuse when either account is inactive.

### `/oauth/authorize`

With the switch on, a signed-out visitor sees "Sign in to connect {client}" with "Sign in
with email" (`/sign-in?callback=<authorize path>`), not "Continue with Tesla". A signed-in
visitor goes through the same gate as pages (email, then Tesla) before the consent screen;
the callback brings them back with the authorize parameters. Switch off: unchanged.

## Observability

- `auth.gate.shown { reason, path }`: which gate screens people hit.
- `accounts.provider-connect.result { provider: 'tesla', outcome: 'same' | 'folded' |
  'refused', reason?, account, resolvedAccount }`: fingerprints only.
- `accounts.fold.failed { stage, account, resolvedAccount }` on an aborted fold.
- `tesla.sign-in.web-rejected { loginId, reason }` (switch on): a web Tesla callback that was not a
  connect for the still-signed-in account that started it, or a signed-out deletion for a confirmed,
  inactive or missing account. No session is issued.
- No new Axiom monitor before launch; operator first check: count of `outcome:'refused'`
  and any `accounts.fold.failed` on beta after testing. Add a launch-day monitor in piece 6.

## Testing

- Unit: reason resolution order with the switch on/off; the connect decision table; mask.
- Postgres: fold moves email and passkeys and deletes H; a refused connect leaves no new
  account; concurrent fold attempts produce one outcome; email-confirmation fold.
- Route tests: callback with/without session; `/login` redirect rules; authorize page.
- Beta checklist in the PR: new email account → connect Tesla (new and existing Tesla
  login), existing Tesla session → confirm email, refusal message, OAuth connect from an MCP
  client signed out.

## Docs to update

`Authentication.md` (gate, connect/fold/refuse, OAuth sign-in), `DesignDecisions.md` (one
account per Tesla login, temporary; fold rule), `TODO.md` (provider connection table before
new providers), `docs/voice-and-terms.md` if new terms, folder READMEs touched.

## Left to the builder

- Exact copy within `docs/voice-and-terms.md`.
- Where the gate's "Confirm your email" form lives (reuse `/account` pieces or a small page).
