# Accounts step 2, piece 4b: the domain move (beta first), old-domain carry-over, TRMNL email pause

Date: 2026-12-15. Parent design: [2026-12-14-accounts-email-passkeys-design.md](2026-12-14-accounts-email-passkeys-design.md)
("Matching existing users", "Domains"). Piece 4a (the gate, Tesla connect/fold/refuse) shipped in PR #631:
[2026-12-15-accounts-gate-design.md](2026-12-15-accounts-gate-design.md).

## Why

Grid Squirrel moves from pwusage.fm.rodeo to gridsquirrel.app. Browser cookies are bound to their host, so on
the day of the move every signed-in web user would arrive at gridsquirrel.app signed out. Users with no Tesla
email, or who want a different address, would then have to go through Tesla just to get back to their own
account. The carry-over avoids that: a valid session on the old domain becomes a session on the new one, on the
same account, in a couple of redirects, and then the gate (confirm email, connect Tesla) runs as usual.

The move is built now and switched on for **beta only**, so the whole thing (redirects, carry-over, passkeys
bound to the new host, Tesla callbacks, TRMNL, iOS sign-in) can be tried end to end before launch. Production
switches at launch (piece 6) by configuration alone.

TRMNL screens must never go blank with no way to fix them from the screen. When the account that installed a
screen has no confirmed email, the screen shows a QR code that takes the person to confirm it.

## Goals

- With the move on, the new host is the app's only address for pages; the old host keeps serving what installed
  clients call, and sends page visits to the new host.
- A signed-in visitor to the old host lands on the new host signed in to the same account, with no Tesla trip and
  no email round-trip.
- Turning the move on or off is configuration only. Production stays exactly as today until launch.
- A TRMNL screen whose installing account has no confirmed email shows a "Confirm your email" QR screen.
- The `/no-sites` OAuth dead end (piece 4a leftover) is fixed.

## Non-goals

- Switching production. That is piece 6 (launch), along with partner registration for the new Tesla app,
  retiring the old app and removing the transition copy.
- iOS changes (piece 5). The iOS app keeps calling the old host's API; its Tesla sign-in keeps working through
  the `/login` forwarding below.
- A connection table for future providers.

## Anti-goals (a failure even if it technically works)

- A carry-over link that can sign someone in to **someone else's** account (login CSRF), or that works twice.
- Reviving a session that "Sign out everywhere" ended.
- Breaking installed TRMNL plugins, connected AI apps, or the iOS app on the day of the move.
- Production behaviour changing in this PR.

## Decisions (user, 2026-12-15)

- **Beta gets a second host, `beta.gridsquirrel.app`**, paired with `pwusagebeta.fm.rodeo` the same way
  gridsquirrel.app will pair with pwusage.fm.rodeo.
- **4b includes the domain move, switched on for beta only.** Production switches at launch.
- **TRMNL pause is a QR code** that takes the person to confirm their email.
- **Only the installing account** decides the pause: the screen comes back when that account has a confirmed
  email, whoever else on the site confirms one.
- **Carry-over codes live in a new table** (not the iOS handoff table, not a stateless signed code).

## Approaches considered (carry-over storage)

1. **New `SessionCarryover` table (chosen).** Hashed single-use code, account, session version, return path, a
   short expiry and a used-at time. Matches the parent design ("same shape as the iOS PKCE handoff") and keeps the
   iOS flow's table and guarantees untouched.
2. **Reuse `MobileLoginHandoff`.** Same idea without a table, but that table requires the iOS app's PKCE
   challenge and app state. Making them optional weakens the iOS flow and mixes two purposes.
3. **Stateless signed code.** No table, but not single use: anyone who saw the URL in its first minute could
   replay it. Fixing that needs a used-codes table, which is option 1 with extra steps.

## Design

### Hosts and configuration

- `NEXT_PUBLIC_APP_URL` stays the app's main address (canonical origin). Everything that builds an absolute URL
  already reads it (`getAppBaseUrl`, `accountEmailOrigin`, `mcpServerUrl`, OAuth discovery, email links, TRMNL
  QR codes), so on beta it becomes `https://beta.gridsquirrel.app`.
- **New: `LEGACY_APP_URL`**, the old address (beta: `https://pwusagebeta.fm.rodeo`). Unset means **no move**:
  no redirects, no carry-over, today's behaviour. This is the switch. Production leaves it unset until launch.
  *(Builder's call: the name; a validated parse that refuses credentials, paths and non-https outside local, like
  `accountEmailOrigin`.)*
- `WEBAUTHN_RP_ID` on beta becomes `beta.gridsquirrel.app`. Passkeys made on `pwusagebeta.fm.rodeo` stop
  working, which rehearses the real move (the parent design accepts this; users fall back to email).
- Both hosts serve the same deployment (CI aliases both).
- **Tesla login origin.** `teslaLoginBaseUrl()` and `productionLoginRedirect()` hard-code pwusage.fm.rodeo in
  production. They become keyed to the **consent app**, not the URL setting (the reason they were hard-coded is
  that production auth must not depend on an accidentally changed URL setting): `tesla:pwusage` →
  `https://pwusage.fm.rodeo`, `tesla:gridsquirrel` → `https://gridsquirrel.app` in production; outside production
  the main address. Production behaviour is unchanged (it runs `tesla:pwusage`), and at launch flipping
  `TESLA_CONSENT_APP` moves the login origin with it, which closes the "flipping it alone breaks every login"
  trap noted in `TODO.md`.

### What each host does with the move on

The proxy (`src/proxy.ts`) decides by request host. On the **new host**, nothing changes. On the **old host**:

| Request | Behaviour |
| --- | --- |
| `/api/*` (iOS API, TRMNL device endpoints, MCP, OAuth token, webhooks) | Served as today |
| `/.well-known/*` (old Tesla app key, OAuth discovery) | Served as today |
| `/auth/tesla-callback` | Served as today, so Tesla attempts in flight at the switch finish |
| `/login` (web and iOS `mobile_challenge` logins) | 307 to the same path and query on the new host, before any cookie is set (generalises `productionLoginRedirect`), so the attempt cookie and Tesla's callback are on the same host. Served on the old host instead while production `TESLA_CONSENT_APP` still runs there, so a rollback of that setting alone cannot loop |
| Any other GET/HEAD page navigation, **with** a `site_auth` cookie | Carry-over (below) |
| Any other GET/HEAD page navigation, **without** one | 307 to the same path and query on the new host (set on the canonical origin as parts: `//host` paths cannot leave the site) |
| Anything else (POST to a page, prefetch) | Served as today *(builder's call; nothing should send these after the switch)* |

*(Builder's call: how "page navigation" is detected; `Sec-Fetch-Mode: navigate` / `Accept: text/html` and the
existing prefetch check are the obvious signals.)*

Absolute links issued by the old host after the switch (emails, QR codes) already point at the new host because
they read `NEXT_PUBLIC_APP_URL`. Links issued before the switch (an emailed sign-in link, a printed TRMNL QR)
point at the old host and follow the table: the email challenge and `/continue` are database-backed, so they work
after the redirect.

### Carry-over

A three-hop flow, OAuth-`state` style, so a code minted in one browser cannot be redeemed in another (login CSRF):

1. **Old host, page navigation with `site_auth`:** the proxy sends the browser to
   `https://<new>/carry-over/start?next=<path+query>`.
2. **New host `/carry-over/start`:** sets an httpOnly, `SameSite=Lax`, `Secure` cookie `carryover_nonce_<hash prefix>` (random,
   ~2 minutes) and redirects to `https://<old>/carry-over/issue?nonce=<hash of the nonce>&next=…`. If the new host
   already has a valid session, it skips the hop and goes straight to `next` *(my call: the browser has already
   moved)*.
3. **Old host `/carry-over/issue`:** a route handler (not the proxy) validates the session fully
   (`getCurrentSession`: active account, current `session_version`). If valid, it inserts a `SessionCarryover`
   row bound to the account, its `session_version`, the nonce hash and `next`, and redirects to
   `https://<new>/carry-over/finish?code=<code>`. If not valid (expired, revoked, missing), it redirects to `next`
   on the new host with no code (plain signed-out redirect).
4. **New host `/carry-over/finish`:** claims the row once (`UPDATE … SET consumed_at = now() WHERE code_hash = $1
   AND consumed_at IS NULL AND expires_at > now() RETURNING …`), checks the `carryover_nonce` cookie hashes to the
   row's nonce hash, clears the cookie, and issues the session with
   `issueWebSession(userId, request, 'carry-over', undefined, { continuingSessionVersion })` (the 4a guard: a
   revoked session issues nothing). Then it redirects to `next` (validated with `safeCallbackPath`), and the
   gate runs as on any page. Any failure (unknown, used, expired, nonce mismatch, revoked) redirects to `next`
   signed out, so the person sees the normal sign-in.

Details:
- **`SessionCarryover`** columns: `code_hash` (sha256, unique), `nonce_hash`, `user_id` (FK, `ON DELETE
  CASCADE`), `session_version`, `next_path`, `created_at`, `expires_at` (60 seconds), `consumed_at`. Expired rows
  are pruned on insert, like `EmailChallenge`. Supabase roles get no grants (service role only), as with the other
  auth tables.
- **The code in the URL** never reaches the app's logs or a third party via Referer: `/carry-over/finish` answers with
  `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and redirects at once. Vercel request logs may record
  the URL; acceptable, since the code is single-use, lasts 60 seconds and is nonce-bound.
- **Shared session id.** The row also keeps the old session's `sid` and original sign-in time; the new cookie reuses
  both, so sign-out on either host revokes both and the absolute cap does not restart.
- **Nonce cookie name** is per flow (`carryover_nonce_<first 8 hex of the hash>`) so tabs restored together do not clash.
- **`next`** is a same-site path validated with `safeCallbackPath` at every hop, capped at the 3072 characters
  `/login` accepts.
- **A live old-host cookie stays; a dead one is cleared.** A valid old-host session keeps working, so every later
  page visit repeats the carry-over (cheap, and old bookmarks keep working). When `/carry-over/issue` finds no valid
  session it clears the old `site_auth` cookie, so a signed-out browser stops making the round trip.
- **Pending nonce cap.** With 5 `carryover_nonce_*` cookies pending, start plants no sixth and goes on signed out; the
  in-flight ones are left to finish. Anything but a top-level navigation (`HEAD`, prefetch, non-navigate
  `Sec-Fetch-Mode`) to any carry-over route has no side effects.
- **Carried-over session checks.** `issueWebSession` refuses (`stale_session`) a continued session whose account was
  deactivated or deleted (with or without a `sid`), whose `sid` was signed out, or that passed the 90-day cap during the
  code's lifetime.
- **Rate.** One row per old-host page visit with a cookie; a visitor following a bookmark makes one. No new limit
  needed *(my call)*; `checkAuthRateLimit` is there if beta shows abuse.
- Session method `'carry-over'` is added to `SessionMethod` so `auth.session.issued` says how the session began.

### Connected AI apps (MCP)

During the transition the old MCP address keeps working *(parent design left this to the builder; user agreed
2026-12-15)*: `/api/mcp` accepts either `mcpServerUrl(NEXT_PUBLIC_APP_URL)` or `mcpServerUrl(LEGACY_APP_URL)` as
the `resource`, and old-host OAuth discovery keeps answering. The token endpoint and the consent decision accept
the old resource too, and a refresh that omits `resource` matches whichever accepted resource the grant holds
(found while planning: without this, every grant minted before the switch fails its next refresh). An app that
reconnects picks up the new address.
Removing the old resource is a launch follow-up.

### TRMNL email pause

- In `/api/trmnl/markup`, after the bearer check passes: with `ACCOUNTS_SIGN_IN=on`, if the installing account
  (`TrmnlInstallation.installed_by_user_id`, else the site owner `Site.user_id` for an install with none recorded)
  exists and has no `email_verified_at`, return the existing QR screen (`getQrResponse`) with title
  **"Confirm your email"** and label **"Scan to confirm"**, pointing through `/continue` at `/account`. Copy follows
  `docs/voice-and-terms.md`.
- The email state is read in the same query as the installation (`findByUuidWithSite`), not an extra round trip
  per poll (egress: these endpoints are polled by every device).
- The QR uses the main address, so with the move on it points at the new host.
- Device polls only (`uuid`): the in-app preview (`site_id` mode) keeps rendering the real screen.
- Scanning works for an account with no session on the new host too: `/continue` sends them to sign in by email,
  and connecting Tesla then folds their new email account into the installing account (piece 4a), which gives it
  the confirmed email.
- Switch off: no pause (unchanged).

### `/no-sites` OAuth dead end

With the switch on, a signed-in account already connected to a Tesla login with no energy sites still sees "Try a
different Tesla account" in the OAuth branch, which leads to a refusal (the account is no longer empty). The OAuth
branch shows the same "Sign out to use a different account" guidance as the non-OAuth branch; after sign-out it
continues to `/sign-in?callback=<authorize path>`.

### Also in this PR

- `TODO.md`: piece 4a is merged (#631); 4b's beta setup steps; production launch steps for the move.
- `Authentication.md`: a "Domain move and carry-over" section. `DesignDecisions.md`: why the carry-over uses a
  nonce cookie (login CSRF) and why the login origin follows the consent app.

## Beta setup (user steps, before testing)

1. Cloudflare: `beta.gridsquirrel.app` CNAME to Vercel (`cname.vercel-dns.com`), DNS only (not proxied).
2. Vercel: add `beta.gridsquirrel.app` to the project. Preview env: `NEXT_PUBLIC_APP_URL=https://beta.gridsquirrel.app`,
   `LEGACY_APP_URL=https://pwusagebeta.fm.rodeo`, `WEBAUTHN_RP_ID=beta.gridsquirrel.app`.
3. CI (`ci.yml`, in this PR): alias the preview deployment to both hosts.
4. Tesla developer portal: add `https://beta.gridsquirrel.app/auth/tesla-callback` as a redirect URI on the Grid
   Squirrel app (beta's consent app).
5. Resend: nothing (mail already sends from `mail.gridsquirrel.app`); `EMAIL_ALLOWLIST` unchanged.

## Observability

- `accounts.carryover.issued { account }` (old host) and `accounts.carryover.redeemed { account }` (new host).
- `accounts.carryover.rejected { reason: no_session | stale_session | unknown | used | expired | nonce_mismatch | error }`.
- `auth.session.issued { method: 'carry-over' }` (existing event).
- `trmnl.markup.email-paused { installation }` (fingerprint, once per poll; volume is one line per paused device
  poll).
- Fingerprints only; never an address, code, nonce or path.
- No Axiom monitor yet (Preview logs don't reach Axiom). Operator first check on beta: read Preview logs
  (`vercel logs --environment preview -j`, each request's `logs`) for `issued` ≈ `redeemed` and the
  `rejected` reasons. Add monitors with the production switch in piece 6: `rejected` with `nonce_mismatch`
  spiking, and `issued` without `redeemed`.

## Testing

- Unit: proxy host routing table (move off = unchanged; old host per row); `teslaLoginBaseUrl` by consent app;
  carry-over routes (each failure signs out, never errors; nonce mismatch; revoked session); `/api/mcp` resource
  accepts both addresses only when the move is on; TRMNL pause (installer unconfirmed → QR; confirmed → normal;
  no installer → site owner; switch off → normal).
- PostgreSQL: `SessionCarryover` single use under two concurrent claims; expiry; cascade on account delete;
  `findByUuidWithSite` returns the installer's email state.
- Beta (after setup): signed-in visit to `pwusagebeta.fm.rodeo/` lands signed in on `beta.gridsquirrel.app`;
  signed-out visit redirects; a carry-over URL pasted into another browser signs nothing in; Tesla connect and
  the iOS Tesla sign-in work; an installed TRMNL keeps polling the old host; a TRMNL whose installer has no
  confirmed email shows the QR; a connected AI app keeps working.

## Left to the builder

The `LEGACY_APP_URL` name and parsing; navigation detection in the proxy; route paths (`/carry-over/*` is a
proposal); nonce cookie lifetime (about 2 minutes); whether the proxy or a route handler sends the first hop.
