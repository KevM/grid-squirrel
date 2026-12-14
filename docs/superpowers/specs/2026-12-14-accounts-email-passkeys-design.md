# Grid Squirrel accounts: email + passkeys, Tesla as a connection, move to gridsquirrel.app

Status: design, awaiting approval (2026-12-14). This is step 2 of the Grid Squirrel rebrand.

## Intent

We need to reach every user by email, starting with announcing the rename and the move to
gridsquirrel.app, and for occasional account messages and app notices after that. Tesla
doesn't always give us an email: in production, about one user in eight has none. So we'll
ask every user to confirm an email address, and require one to use the app.

Asking for a confirmed email is also the natural moment to do step 2 of the rebrand: the
confirmed email becomes the account identity in place of the Tesla ID, sign-in moves to
emailed links plus passkeys, Tesla becomes a connection the account holds, and the app moves
to gridsquirrel.app. Users go through one gate, once.

## Goals

- Every user has a confirmed email before using the web app, iOS app or TRMNL screen.
- Sign-in uses an emailed link or a passkey. No passwords anywhere.
- Tesla is a connection on the account, not the account itself.
- Existing users keep their data and their working Tesla connection. They only go to Tesla
  if their connection is broken, and then only once (see "Tesla: two apps, lazy migration").
- New Tesla consents use a new Tesla developer app named Grid Squirrel, so Tesla shows the
  new name.
- The app is served from gridsquirrel.app. The old domain keeps serving only what must keep
  working.
- Announcements reach users through Resend, with an unsubscribe link.

## Non-goals

- Passwords, or any sign-in through a third-party identity provider (no Sign in with Tesla,
  Google or Apple as account sign-in).
- Generalizing connections to other data sources (Enphase etc.). The per-connection "which
  app issued this" field is named so it could generalize later; nothing else is built for it.
- Retiring the old Tesla developer app. That comes later, once few connections still use it.
- A newsletter system, email templates editor, or email preferences beyond unsubscribe.
- Backward compatibility for old iOS builds (the app is in TestFlight beta; mobile APIs change
  in place).

## Anti-goals (would make this a failure even if it works)

- A user who goes to Tesla twice: once during the gate, and again later for the new Tesla app.
- An existing user losing data or ending up with a second, empty account.
- Dev or beta emailing real users. The Dev database is a copy of production and keeps real
  user emails (`docs/dev-database-copy.md`).
- TRMNL screens going blank with no way for the user to fix it from the screen.
- Blowing Resend's free daily cap (100 transactional emails/day) on launch day so that
  sign-in links stop arriving.

## Constraints

- **Free tier.** Resend free plan: 3,000 transactional emails/month, 100/day (UTC day),
  3 domains, broadcasts unlimited to up to 1,000 contacts/month with an unsubscribe link.
  Vercel Hobby (60 s function cap). Supabase quota is shared with Dev.
- **Passkeys are bound to a domain** (the WebAuthn relying-party ID). Passkeys must be created
  on gridsquirrel.app; any created on pwusage.fm.rodeo would not work after the move. So no
  passkey UI ships on the old domain.
- **Tesla tokens are tied to the Tesla developer app that issued them.** A refresh must use the
  issuing app's client ID and secret.
- **Existing load-bearing decisions stay**: the cross-instance Tesla claim pattern, the
  subject-binding rules in `Authentication.md` "Email uniqueness", `session_version`
  revocation, the iOS PKCE handoff and the TRMNL bearer auth. Read `DesignDecisions.md` before
  changing any of them.
- **Copy** follows `docs/voice-and-terms.md`.
- **Public repo**: no personal details in committed files or PR text.

## Approaches considered

Rollout:

1. **Build in pieces, launch with one switch (chosen).** Each piece ships to production
   switched off and is tested on its own; launch day turns on the gate, points
   gridsquirrel.app at Vercel and sends the move email. One user-visible change, each piece
   proven first.
2. One release with everything. Fewest moving parts to coordinate, but a very large PR across
   sign-in, Tesla, TRMNL and iOS; any bug blocks the launch and nothing can be tried on
   production first.
3. Email gate first on the current domain, accounts and move later. Collects emails sooner,
   but passkeys made on the old domain stop working after the move, and users go through a
   gate twice. Ruled out.

Sign-in building blocks:

1. **Extend the existing session (chosen).** Keep the `site_auth` JWT cookie, the OAuth 2.1
   server, integration tokens and the iOS PKCE handoff. Add two new ways to *start* a session:
   an emailed link/code (a one-time token stored hashed in Postgres) and a passkey verified
   with SimpleWebAuthn (`@simplewebauthn/server` + `@simplewebauthn/browser`). Everything
   downstream of session issuance is unchanged.
2. Adopt an auth library (Better Auth, with its magic-link and passkey plugins). Ready-made
   flows, but it brings its own user/session/account tables and cookie, forcing a migration of
   `User`, `site_auth`, the OAuth server and the iOS handoff, or two session systems side by
   side. Rejected as too much churn for two sign-in methods.

## Design

### Account and sign-in

- **Identity.** The account is the `User` row; its confirmed email is how the person signs in.
  Add `email_verified_at` (null = not confirmed). Existing `User.id` values stay as they are
  (no rekeying); new accounts get a generated id. `User.email` stays unique case-insensitively.
- **Emailed sign-in.** The user enters an email; we send an email containing both a link and
  a 6-digit code (*builder's call on code length; my call to include both*). The link covers
  the normal case; the code covers opening the email on a different device than the one
  signing in, and the iOS app. Tokens are single-use, short-lived (around 15 minutes) and
  stored hashed. Completing either one confirms the email and starts a session.
- **Code entry supports Apple's security-code autofill (user requirement).** On iOS and macOS,
  Mail-delivered codes can be offered above the keyboard, but only when the field follows the
  platform conventions:
  - **Web:** one single field, never six separate boxes (split boxes break autofill and
    paste): `<input type="text" autocomplete="one-time-code" inputmode="numeric"
    pattern="\d{6}" maxlength="6" required>`, with a visible label. Accept a pasted code
    with spaces or a dash stripped. Submit automatically once six digits are entered.
  - **iOS app:** a single `TextField` with `.textContentType(.oneTimeCode)` and
    `.keyboardType(.numberPad)`, same auto-submit and paste handling.
  - **Email body:** state the code in plain text close to the word "code" ("Your Grid
    Squirrel sign-in code is 123456"), early in the message and in the plain-text part, not
    only inside an image or styled HTML. Put the code in the subject too. End with the
    origin-bound line `@gridsquirrel.app #123456` (the WICG origin-bound one-time code
    format; harmless in email and lets browsers that support it match the code to the site).
  - **Verify on device** with Apple Mail on iPhone and Mac before launch: the code is offered
    in Safari and in the app. Record the result in the PR.
- **Passkeys.** After the first emailed sign-in on a device, offer "Use Face ID / Touch ID next
  time?" Optional. Relying-party ID `gridsquirrel.app`. "Email me a link instead" is always
  available as the fallback. Users can see and remove their passkeys in Settings.
- **Changing email.** Settings lets the user change their email; the new address must be
  confirmed by link/code before it replaces the old one.
- **Sessions.** Same `site_auth` JWT and `session_version` revocation. Raise the absolute cap
  from 30 to 90 days, still sliding with use (*my call, made in the conversation*), so most
  people rarely see the sign-in screen.
- **Abuse limits.** Rate-limit sign-in email sends per address and per IP, stored in Postgres
  so all instances share the count (same pattern as `GrantRateLimit`). An email to an address
  with no account creates nothing until the link/code is completed. *Exact limits are the
  builder's call.*

### The gate

A signed-in page runs only when the account has a confirmed email **and** a working Tesla
connection. "Working" means what it means today: the DB-derived `tesla-reconnect` check
(`requiresTeslaReconnect`, refresh outcome recorded by the refresh path), not a live Tesla
call per page. This extends the existing `resolveReauthReason()` / `SignInRequired` mechanism
(`cmd/next-app/src/lib/reauth.ts`) with new reasons rather than adding a parallel gate.

Flow on gridsquirrel.app:

1. **Email.** Enter an email (pre-filled with the Tesla email when we know it) and complete
   the link or code. "Check your inbox" screen offers resend, change address, sign out.
2. **Tesla.** If the account has a working Tesla connection, continue. If it has none (new
   user) or it is broken, send the user to Tesla through the **new** Tesla app.
3. **Passkey offer**, then the dashboard.

Declining to give an email means no access, the same as declining to connect Tesla today.
Existing Tesla connections and data are kept so the user can finish later.

### Matching existing users to their accounts

Cookies don't carry over from pwusage.fm.rodeo to gridsquirrel.app, so an existing user
arrives signed out. We match them in this order:

1. **Carry-over from the old domain (my call).** A visitor to pwusage.fm.rodeo with a valid
   `site_auth` session is redirected to gridsquirrel.app with a one-time, short-lived handoff
   code (same shape as the iOS PKCE handoff: hashed, single-use, bound to `session_version`).
   gridsquirrel.app exchanges it for a session on the same account, then runs the gate. This
   lets users with no Tesla email, or who want a different address, keep their account
   without a Tesla trip.
2. **Email match.** A signed-out user who confirms an email equal to an existing account's
   `tesla_email` signs in to that account. Inbox confirmation alone is enough; no Tesla
   connection is required for this match (*user decision, 2026-12-14*: email ownership is the
   accepted recovery proof, and requiring Tesla would send healthy users to Tesla). Confirming the address proves they own the inbox
   Tesla verified for that account.
3. **Tesla match.** Anyone else connects Tesla; the Tesla identity links them to an existing
   account per the rules in `Authentication.md` "Email uniqueness". The Tesla `sub` is the
   same across the old and new Tesla apps (step 0, 2026-12-14).

If none matches, it's a new account. An identity conflict (two accounts claiming one Tesla
identity) fails closed and is resolved by an admin, as today.

**Empty accounts fold into existing ones (my call).** An account created at the email step
holds nothing until Tesla is connected. If its first Tesla connection identifies an existing
account (by `sub`, or by its energy sites if step 0 shows `sub` differs), the confirmed email
moves onto the existing account, the session switches to it, and the empty account is
deleted. So an existing user with no Tesla email and an expired session ends up back in their
own account, not a second empty one. If the match is ambiguous, it fails closed for an admin
to resolve, as identity conflicts do today.

**Tesla email and confirmed email are kept separate (user requirement).**
- `tesla_email` holds the email from the Tesla profile. Only Tesla logins write it, and each
  one refreshes it. It is used to pre-fill the email step, for the email match below, and for
  the one-time move announcement. Nothing else sends to it, and it never signs anyone in by
  itself.
- `User.email` holds only an address the user confirmed by link or code, with
  `email_verified_at`. Only the confirmation flow writes it. It's the address for sign-in,
  account mail and announcements.
- The migration moves every existing `User.email` value to `tesla_email` and leaves
  `User.email` empty, because none of today's addresses were confirmed by the user. Every
  existing reader of `User.email` (site member lists, admin, account deletion, the TRMNL
  webhook, profile) is checked and pointed at the right column.
- Tesla-side reconciliation (`reconcileAccount`) matches on the Tesla subject and
  `tesla_email`, never on the confirmed address. The email match in step 2 above compares the
  newly confirmed address with `tesla_email`.

### Tesla: two apps, lazy migration

- **A new Tesla developer app named Grid Squirrel**, registered to gridsquirrel.app, with the
  same scopes as today (`openid email offline_access user_data energy_device_data
  energy_cmds`) and partner registration in every region we use
  (`scripts/register-tesla-partner.ts`). Applying for it is on the critical path.
- **Record which Tesla app issued each connection.** Today one global client ID
  (`PUBLIC_TESLA_OAUTH_CLIENT_ID`, used in `tesla-auth.ts`, `tesla-auth-service.ts`,
  `trmnl-service.ts`) is used everywhere. Every row that stores Tesla tokens gets a field naming
  the issuing app (generic name, e.g. `connection_client`), set to the old app for all existing
  rows. Refreshes use that app's credentials.
- **Every new consent uses the new app**, and stamps the field. A user who reconnects is moved
  to the new app permanently, so nobody reconnects twice.
- **Retirement** of the old app (count old-app connections, email the stragglers) is a
  follow-up, not part of this work.

### Domains

- **One Vercel project serves both domains.** No second deployment, so no extra GitHub Actions
  work; the beta deployment carries on as it is.
- **gridsquirrel.app** becomes the canonical origin (replace the Cloudflare 302 with pointing
  the domain at Vercel). Everything that builds absolute URLs or hard-codes the origin moves
  to it, including the production login origin (`tesla-login-attempt.ts`), the MCP `resource`
  (`mcpServerUrl()`), OAuth discovery documents and email links.
- **pwusage.fm.rodeo** keeps serving:
  - the old Tesla app's public key, until that app is retired;
  - TRMNL device endpoints (`/api/trmnl/*`), because installed plugins call this host;
  - the iOS API for builds that haven't updated yet (*builder may drop this if the switch is
    coordinated with a TestFlight build; old builds need no compatibility*);
  - everything else: page navigations redirect to gridsquirrel.app (with the session
    carry-over above).
  `site_auth` JWTs, TRMNL installation tokens and integration tokens don't depend on the
  host, so they stay valid when presented to gridsquirrel.app (only browser cookies are
  host-bound, which the carry-over handles).
  MCP clients connected to the old `resource` will need to reconnect; *builder decides whether
  to keep the old resource valid for a transition period.*
- **Public-key route by host.** Replace the static
  `public/.well-known/appspecific/com.tesla.3p.public-key.pem` with a route that serves the old
  app's key on pwusage.fm.rodeo, the new app's key on gridsquirrel.app, and 404 on any other
  host. Separate key pairs per app, so retiring one never touches the other. Private keys live
  in environment variables.

### TRMNL

When the screen's site has **no member with a confirmed email**, the markup route returns the
existing full-screen QR mode (`getQrResponse` in `src/app/api/trmnl/markup/route.ts`) with
"Confirm your email to keep this screen updating". The QR goes through the existing
`/continue` gate to the sign-in/confirmation flow on gridsquirrel.app. As soon as any member
of the site confirms, the screen resumes on its next refresh. No grace period: the pause starts
when the gate launches.

### iOS

- Replace the Tesla sign-in in `ASWebAuthenticationSession` with the account sign-in: email +
  code, or passkey through Apple's native passkey APIs, against gridsquirrel.app.
- Associated domains `webcredentials:gridsquirrel.app` (and the matching
  `apple-app-site-association` on the web side) so web and app share passkeys.
- The session still ends in the same `site_auth` cookie in the App Group store; widgets keep
  working unchanged.
- Tesla connect/reconnect still opens Tesla in `ASWebAuthenticationSession`, now via the new
  Tesla app.
- *Builder's call*: whether the app exchanges its existing old-domain session for a
  gridsquirrel.app one on first launch of the new build, so current users skip the email
  sign-in screen and go straight to confirming.

### Email (Resend)

- **Sending domain** `mail.gridsquirrel.app` (subdomain, set up in Resend by the user,
  2026-12-14), with SPF, DKIM and DMARC records in Cloudflare DNS. Sender address is the
  builder's call (e.g. `hello@mail.gridsquirrel.app`).
- **Transactional** (link/code, email-change confirmation) through the Resend API from Next.js
  routes.
- **Announcements** as Resend broadcasts to an audience, which adds the unsubscribe link. A
  daily GitHub Actions job (also run before each broadcast) syncs Resend's contacts to the
  confirmed emails in the database: it adds new ones and removes those whose account is gone.
  The full-access Resend key it needs lives only in GitHub, never on Vercel (*user decision,
  2026-12-14*); the app holds only the sending-only key. Resend keeps the unsubscribe state.
- **Non-production never emails real users.** Dev, beta, preview and local send only to an
  allowlist of addresses from an environment variable and log the rest.
- **Launch-day volume.** The move announcement is one broadcast at launch (broadcasts don't
  count against the transactional cap; we have under 100 users, far below the 1,000-contact
  limit). The sign-in emails it triggers are transactional and capped at 100/day. Users act
  over several days, so we expect to stay under, but a `429 daily_quota_exceeded` from Resend
  must show "We couldn't send your email right now. Try again after <time>" rather than a
  generic error, and be logged. If launch day hits the cap anyway, upgrading Resend for one
  month is the fallback (*my call; batching the announcement was dropped because the gate is
  global and unannounced users would hit it with no warning*). Passkeys reduce repeat sign-in
  emails after that.
- **Privacy page** gains Resend as a processor and the announcement/unsubscribe terms.

### The move announcement

One-time notice to every account with an email on file (from Tesla or confirmed): we're now
Grid Squirrel at gridsquirrel.app; sign in there and confirm your email to keep the app and your
TRMNL screen working. Sent as a single broadcast with an unsubscribe link on launch day.

## Step 0: Tesla identity test (before any account work depends on it)

Once the new Tesla app exists, sign in to both apps with the same test account and compare
(**result, 2026-12-14: `sub` matches and no new site appeared**; see `DesignDecisions.md`):

- the ID-token `sub`;
- the energy site IDs returned by the products call.

If both match, Tesla matching links accounts by `sub` as today. If not, the plan still works
(matching order above puts carry-over and email first), but Tesla matching must fall back to
email plus the user's sites, and the site-membership code must not treat new site IDs as new
sites. Record the result in `DesignDecisions.md`.

## Pieces (each ships switched off)

Order is a suggestion; 1 and 2 can run in parallel.

1. **Tesla:** apply for the new app (user action), step 0 test, per-connection issuing-app
   field and dual credentials, public-key route by host, partner registration.
2. **Email:** Resend setup and DNS, sending module with non-production allowlist, delivery
   observability. (Contact sync moved to piece 3, where confirmed emails first exist.)
3. **Accounts:** `email_verified_at`, emailed link/code sign-in, passkeys, email change,
   90-day sessions, rate limits, daily contact sync.
4. **Gate:** new reauth reasons, gate screens, matching order (including the old-domain
   carry-over), TRMNL QR, `/oauth/authorize` sign-in switched to the account sign-in.
5. **iOS:** new sign-in, associated domains, Tesla connect via new app.
6. **Launch:** point gridsquirrel.app at Vercel, flip canonical origin and gate switch, ship the
   iOS build, send the announcement broadcast.

## Docs to update in the same changes

`Authentication.md` (new sign-in workflows, identity, matching, two Tesla apps, domains),
`DesignDecisions.md` (why two Tesla apps with lazy migration; step 0 result; why passkeys only
on the new domain), `docs/voice-and-terms.md` if new terms appear, the privacy page,
`TODO.md` (old Tesla app retirement follow-up), and folder READMEs touched.

## Left to the builder

- Schema details: table and column names, where the Tesla connection fields live (today on
  `User` and `Site`), migrations.
- Exact token lifetimes, code length, and rate limits.
- Email templates and sender address, within `docs/voice-and-terms.md`.
- The launch switch mechanism (environment flag or similar).
- Whether the old domain keeps serving the iOS API and the old MCP `resource` for a while.
- Whether iOS exchanges its old session on first launch of the new build.
