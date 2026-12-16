# Accounts step 2, piece 5: iOS sign-in with email and passkeys

Parent spec: `docs/superpowers/specs/2026-12-14-accounts-email-passkeys-design.md` ("iOS"). Web pieces 1 to 4b are
merged (email and passkey accounts, the gate, the domain move with carry-over on beta). The Grid Squirrel Tesla app is
partner-registered (`na`, `eu`) and beta consents through it.

## Intent

In the iOS app, Tesla stops being how you sign in, as on the web. You sign in natively with your email and a 6-digit
code, or with a passkey shared with the website. Tesla becomes a connection made after sign-in, through the Grid
Squirrel Tesla app. The session still ends up as the `site_auth` cookie in the app's cookie storage, so widgets keep
working unchanged.

## Goals

- With the accounts switch on, the app signs in by email + code or passkey; with it off (production until launch), the
  app behaves exactly as today (Tesla sign-in).
- The app follows the server's gate: confirm email, connect Tesla, reconnect Tesla.
- Passkeys are shared between the app and the website for the same host.
- TestFlight builds can ship any time before launch; launch only flips the server and the Release host.

## Non-goals

- Carrying the current session over to the new host. Users sign in again by email; their Tesla-linked account is found
  by email, or by the 4a fold after Tesla connect (user decision: "They can always re-auth").
- Native account management (passkey list, email change, account deletion). Settings links to the web `/account`
  page, where the user signs in (one passkey tap). An app-to-web session handoff is a follow-up only if this proves
  annoying.
- Universal links for the emailed sign-in link. In the app, the code is the path; the link opens Safari.
- Compatibility with old iOS builds (TestFlight beta).

## Anti-goals

- A second session system: the app's session is the same `site_auth` JWT the web issues.
- A Tesla login in the app's sheet that lands on a different account than the one signed in (see "Tesla connect").
- Breaking the current production app before launch (switch off must mean today's behaviour, byte for byte where the
  server is concerned).

## Constraints

- Code entry: one `TextField` with `.textContentType(.oneTimeCode)` and `.keyboardType(.numberPad)`, paste with spaces
  or a dash stripped, auto-submit at six digits (parent spec).
- Passkeys are bound to `WEBAUTHN_RP_ID`, and the server only offers them on exactly that host
  (`passkeysAvailableForHost`). The app's API host must therefore be the relying-party host: `beta.gridsquirrel.app`
  for Debug builds, `gridsquirrel.app` for Release after launch. The sandbox (`dev.sh`) host has no passkeys.
- Native passkeys need associated domains (`webcredentials:<host>`) and an `apple-app-site-association` file on that
  host. Apple's CDN fetches it when the app is installed and refreshes it periodically, so the file must be reachable
  before the build ships, including through the Cloudflare rule on `gridsquirrel.app` (today it passes only
  `/.well-known/appspecific/` and `/.well-known/acme-challenge/`).
- iOS CI: `swiftformat --lint` and `swiftlint --strict`, zero compiler warnings (`cmd/ios-app/AGENTS.md`).
- Voice and terms: `docs/voice-and-terms.md`. No "Sign in with Tesla" once the switch is on.

## Approaches

1. **Native screens calling the existing web endpoints (chosen).** SwiftUI screens for email, code and passkey call
   `/api/auth/email/start`, `/api/auth/email/verify`, `/api/auth/passkey/options` and `/api/auth/passkey/verify`
   with the app's `URLSession`. Those already set `site_auth` (and the `webauthn_challenge` cookie between passkey
   calls), so the session lands where widgets expect. Native requests send no `Origin` or `Sec-Fetch-Site`, so
   `isCrossOriginRequest` already lets them through, and a native passkey assertion's origin is `https://<rp id>`,
   which matches the server's `expectedOrigin`. Matches the parent spec; feels like an app; most iOS work.
2. **The web `/sign-in` page in the system sheet.** Carry `mobile_challenge` through the email and passkey flows and
   end in the existing mobile handoff. Least iOS code and no associated domains, but it is the web-sheet experience
   being replaced, and the email and passkey server flows would need mobile branches.
3. *(Dropped)* Native email with a web-sheet passkey: the cost of both, the polish of neither.

User picked 1.

## Design

### Switch and host

- The app learns whether accounts are on from the server, never from the build. **My call:** `GET /api/auth/status`
  already returns a `reason` only when the switch is on (`{ error, reason: 'signed-out' }`, 401, for a signed-out
  caller). The app calls it before showing the sign-in screen; a `reason` means accounts on. *(Builder may add an
  explicit field instead, e.g. `accounts: true`, if relying on the field's presence is too implicit; it must not change
  today's switch-off bodies.)*
- Hosts per configuration: Debug and DebugOptimized → `PWUSAGE_DEBUG_API_ORIGIN`, changed from
  `https://pwusagebeta.fm.rodeo` to `https://beta.gridsquirrel.app`. Release stays `https://pwusage.fm.rodeo` in this
  piece; the launch build (piece 6) switches it to `https://gridsquirrel.app` and adds that host to
  `AppConfiguration.releasedAPIOriginHosts`.
- Widgets read the same origin setting and cookie store; nothing else changes for them.

### Sign-in (switch on)

- Screen: **Continue with email** and **Sign in with a passkey** (the latter only when the server says passkeys are
  available for the host; builder's call how that's signalled, e.g. a field on the status response or the passkey
  options call answering 404).
- Email: enter email → `POST /api/auth/email/start` → code screen → `POST /api/auth/email/verify` with the code →
  `site_auth` set → `restoreAuthenticatedSession()` path as today. "Send a new code" and the server's rate-limit
  answers (`retry_later` with `retryAfter`) are shown plainly.
- Passkey: `POST /api/auth/passkey/options` → `ASAuthorizationPlatformPublicKeyCredentialProvider` assertion →
  `POST /api/auth/passkey/verify` → `site_auth` set.
- After the first email sign-in on the device, offer once: "Use Face ID next time?" → `/api/account/passkeys/registration-options`
  → native registration → `/api/account/passkeys/registration`. Skipping is remembered on the device. The web's
  passkey-offer cookie logic does not apply to the app.
- Sign-out stays `POST /logout` plus clearing local state, as today.
- After a switch-on sign-in the app has a fresh session; any existing Tesla-only session on the old host is simply
  replaced (no carry-over).

### Gate

Today the app never calls `/api/auth/status`: it reacts to 401 and to `TESLA_CONNECTION_REQUIRED` on data calls, and
the mobile data APIs do not enforce the email gate (only web pages and `/api/auth/status` know `email-unconfirmed`).
**My call:** the app enforces the gate itself. It reads `/api/auth/status` on launch, on return to the foreground and
after sign-in, and follows the reason. Server-side enforcement on every mobile endpoint is not needed while the only
clients are builds that check; at launch, the existing minimum-version answer (426, `AppUpdateRequirement`) makes
older builds update. A data call's `TESLA_CONNECTION_REQUIRED` keeps routing to Reconnect Tesla as today.

| Reason | App shows |
| --- | --- |
| none (204) | the app |
| `signed-out`, `session-expired` (401) | the sign-in screen |
| `email-unconfirmed` (409) | native "Confirm your email": email (prefilled if known) → code → done, via `/api/account/email` and `/api/account/email/verify` |
| `tesla-connect` (409) | "Connect Tesla" → Tesla connect (below) |
| `tesla-reconnect` (409) | "Reconnect Tesla" → Tesla connect (below) |

Copy follows the web gate screens (`SignInRequired`), with "Reconnect Tesla", never "Sign in with Tesla".

### Tesla connect

The app's sheet (`ASWebAuthenticationSession`) does not share the app's cookies, so `/login` there would see a
signed-out browser and run a plain Tesla sign-in. For an email-only account that resolves to, or creates, a different
account: the anti-goal. **My call (the only sensible way):** a short-lived connect ticket.

- `POST /api/mobile/connect-ticket` (authenticated by the app's `site_auth`) returns a random single-use ticket,
  stored hashed with the account id and its `session_version`, expiring in about 5 minutes.
- The app opens `/login?mobile_challenge=…&mobile_state=…&connect_ticket=…` in the sheet, as today plus the ticket.
- `/login` redeems the ticket (single use, unexpired, `session_version` still current) and treats the attempt as a
  connect for that account (`connectUserId`), exactly as a signed-in web connect. A bad ticket refuses with the
  existing mobile error callback; it never falls back to a plain sign-in.
- The callback and the mobile handoff then run as today; the app swaps the handoff for the continued session.
- Same shape as the carry-over and mobile handoff tables (hashed, single-use, bound to `session_version`); builder
  decides whether it is a new table or a `kind` on an existing one.

With the switch off, Tesla sign-in in the sheet is unchanged.

### Associated domains and AASA

- Entitlement `com.apple.developer.associated-domains`: Debug configurations `webcredentials:beta.gridsquirrel.app`;
  Release `webcredentials:gridsquirrel.app` (harmless before launch).
- Web: a route at `/.well-known/apple-app-site-association` serving
  `{"webcredentials":{"apps":["<team id>.fm.rodeo.pwusage"]}}` as `application/json` on `beta.gridsquirrel.app` and
  `gridsquirrel.app` (builder's call whether by host or everywhere; it is public).
- Cloudflare: add `/.well-known/apple-app-site-association` to the `gridsquirrel.app` pass-through rule now, so Apple
  can fetch it before the launch build ships.

### Presentation anchor (Mac fix)

`MobileAuthService.presentationAnchor` returns the key window, else a fresh `ASPresentationAnchor()`. When the app runs
on a Mac and no window is key at that moment, the fresh anchor has no frame and macOS places Tesla's sign-in window at
the bottom left of the screen (seen by the user). One shared helper picks a window from the foreground-active scene
(key window first, then any window of that scene) and never returns a fresh anchor; the Tesla sheet and the new
passkey prompts (`ASAuthorizationController`) both use it.

### Password managers

Nothing special to build. The Mail code is offered by the system whatever the AutoFill provider. With 1Password (or
another provider) enabled for passkeys, registration and sign-in show that provider's sheet; the passkey is shared with
the web because both use the same relying-party domain. Test once on device with 1Password as a provider.

### Settings

- "Account" row opens `https://<host>/account` in Safari (not the sheet). Shown only when accounts are on.

## Observability

- Server: the connect ticket logs `accounts.mobile-connect-ticket.issued` / `redeemed` / `rejected { reason:
  unknown | used | expired | stale_session }` with account fingerprints only; existing `auth.session.issued` (methods
  `email`, `passkey`) and `tesla.sign-in.*` (`loginKind: 'mobile'`) cover the rest.
- App: existing OSLog categories; no tokens, codes or emails in logs.
- Operator first check: a mobile Tesla connect that ends on the wrong account shows `accounts.provider-connect.result`
  with `resolvedAccount` ≠ `account`; ticket rejections spike if the app sends stale tickets.

## Testing

- Server unit and Postgres tests for the ticket (single use, expiry, stale `session_version`, refusal never falls back
  to sign-in) and the AASA route.
- iOS unit tests for the switch detection, gate routing (including foreground re-checks), code field normalisation and
  the ticket in the login URL.
- On device (beta): the Tesla sheet on a Mac opens over the app window, email + code with Mail autofill offered, a passkey saved to and used from 1Password, passkey created in the app works on the web and vice
  versa, confirm email, Tesla connect through Grid Squirrel lands on the same account, widgets update after sign-in,
  switch off (point a Debug build at the sandbox with the switch off) shows Tesla sign-in.

## Left to the builder

- How passkey availability and the switch are signalled to the app (within the rules above).
- Screen layout and copy within `docs/voice-and-terms.md` and the web gate's wording.
- Ticket storage (new table or shared) and exact lifetime.
- Whether the AASA route is per host.
- Setting the minimum app version (426) at launch is piece 6's step; this piece only makes sure the new build passes it.
- Where the "skip the passkey offer" choice is stored on the device.
