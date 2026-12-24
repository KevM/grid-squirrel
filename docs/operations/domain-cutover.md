# Domain and account cutover

**HOLD until separately authorized.** This is the domain portion of
[launch verification](launch-verification.md), C6–C8 and D1–D3. It records source expectations,
not deployed state. Use a private record with UTC window, owner, candidate and fallback revisions,
host, client/build, phase, result and blocker. Keep request URLs with queries, identities, cookies,
codes and provider payloads out of evidence.

## Before the change

1. Release owner requires A–B, C1–C5, beta C6–C8, existing C9 evidence and D1. Rehearse
   candidate → fallback → candidate on disposable fixtures first. Record the compatible schema,
   routes, controls, scheduler, pending work and restoration behavior. A fallback that needs the
   previous signing key or drops account support is unsafe. Hold for a forward fix if none qualifies.
2. Operations verifies both production aliases can reach one release with valid TLS. The
   [last recorded edge rule](../../TODO.md#tesla-production-migration-and-old-app-retirement)
   sends most new-host traffic back to the old host. Remove that reverse redirect **before** old
   pages forward or the hosts loop. Preserve ACME and Tesla public key paths. Require direct
   Apple association JSON at `/.well-known/apple-app-site-association`, matching the signed
   app's team and bundle ID, Associated Domains capability and release webcredentials entitlement.
   Confirm production Tesla partner registration in NA and EU, callback registration on each
   respective host and continued refresh support for both apps. Beta uses Dev, so cannot prove this.
3. Web owner verifies backup, both email migrations and retirement of all old email writers while
   accounts remain off. Require zero unverified non-null account emails under the
   [cleanup gate](../../TODO.md#accounts-emailed-sign-in-and-passkeys-manual-steps-2026-12-15-branch-feat-accounts).
   Any residual rows go to the data owner for reviewed cleanup and recount. Verify sender, delivery
   and quota headroom. Enable and verify first-party sign-in before deploying the
   [permanent redirect](../../cmd/next-app/next.config.ts) from `/profile` to `/account`.
   With accounts disabled, the destination returns 404.
4. Warn users to sign in again, request fresh codes and restart pending consent. Preserve installed
   clients and the minimum version. Verify an accessible replacement and recovery path for Tesla-only
   builds before relying on email sign-in. Do not combine the server move with a forced update.

## Authorized release sequence

Use the same candidate on both aliases. Prepare the production build with the new public URL.
Coordinate the following as one activation after the gates above. Avoid serving mixed signing
generations. Confirm edge routing before admitting traffic.

| Setting | Production target |
| --- | --- |
| NEXT_PUBLIC_APP_URL | https://gridsquirrel.app |
| LEGACY_APP_URL | https://pwusage.fm.rodeo |
| WEBAUTHN_RP_ID | gridsquirrel.app |
| ACCOUNTS_SIGN_IN | on |
| TESLA_CONSENT_APP | tesla:gridsquirrel |
| AUTH_SECRET | Fresh production-only signing key, managed by owner |

Rehearse with pwusagebeta.fm.rodeo → beta.gridsquirrel.app and the beta RP, using the beta
alias workflow for both names. Production consent follows the selected Tesla registration even
when the public URL differs. In preview it follows the configured URL. See
[login routing](../../cmd/next-app/src/lib/tesla-login-attempt.ts).

## Owner acceptance matrix

Run with controlled accounts first on authorized beta and again on production under D3. Record
unavailable cases as gaps. A route responding does not prove a successful sign-in.

| Surface | Required observation |
| --- | --- |
| Both hosts | Check TLS, revision and healthy /api/health. An old signed-out bookmark gets a no-store 307 preserving path and query. No return loop. Check an already open old tab, reload, back and two restored tabs. API, discovery, Tesla callback and carry-over issue stay local. Verify webhook delivery separately. |
| Rotation | On clean new-host state, try pre-launch sessions on both hosts and iOS. Reject access and renewal. An old cookie can start transfer, but issue must clear it and return signed out. Pending email codes and signed consent must fail. Existing Tesla links must survive. |
| Valid transfer | Separately rehearse with a current old-host session under the same key. Follow new start → old issue → new finish. Preserve account, destination, session identity and original age. Reject expiry, replay, wrong browser and revocation between hops. Reconnect then sign out on one host and check both. |
| Email and passkeys | On web and physical iOS using the new host, receive and verify a fresh code, check the intended dashboard, enroll, sign out and sign in with the passkey. Verify browser ↔ native use on that RP. No legacy or preview-alias offer or registration. Check both methods in auth telemetry. Sign out everywhere, check both hosts and devices reject old access, then recover by passkey. |
| Old iOS and widget | Verify API calls stay on the installed origin, email flow where supported, session refresh, cold launch and widget refresh. Old /login forwards mobile parameters intact. With accounts on, a plain Tesla mobile attempt for a confirmed account must return account_sign_in_required without handoff. Verify unconfirmed legacy login separately. Require usable recovery or hold. Check supported builds and 426 for a version below the configured minimum. Missing version headers bypass that comparison. |
| Tesla | Signed-out ordinary web /login leads to account sign-in. Check an in-flight old callback during the switch. A pre-gate web attempt without connect identity may need to restart at sign-in. With separate consent verify web and mobile connect and reconnect, intended home and fresh read-only data. Reject switched accounts and expired or reused mobile tickets without falling back to login. Only an empty account can fold into an active unclaimed Tesla account. Check email and passkey continuity and no duplicate. |
| Connected apps | Verify old discovery and existing MCP refresh with omitted and original resource, then read via the stored resource. Verify new consent on the canonical resource and rejection of unrelated resources. Check existing integration access and TRMNL polling. Unconfirmed installers should see the confirmation QR, confirmed installers the expected screen. |

**Timing gap.** Rotation rejects old session signatures. It does not itself invalidate an already
issued [carry-over row](../../cmd/next-app/src/lib/accounts/session-carryover-repo.ts).
[Finish](../../cmd/next-app/src/app/carry-over/finish/route.ts) checks the claim, browser nonce and
session continuity. Verify the move was off before rotation. If previously active, stop old issuance
and drain outstanding claims for at least their 60-second lifetime before accepting transfers.
Separately rehearse pending mobile handoffs and connect tickets across rotation. Do not infer
their invalidation from a rejected cookie.

## Rollback and follow-through

- On loops, wrong-account access, stale-session acceptance, failed recovery, broken refresh or
  control incompatibility, halt invitations and notify responders privately. Before activation,
  keep the previous working release and routing. After activation, use only the separately approved
  D1 fallback on **both** aliases. Retain the rotated key, account data, RP, dual resources, both
  Tesla registrations and callback paths. Never restore the old reverse redirect while forwarding
  is active. A consent-only fallback affects new attempts and requires separate validation.
- Repeat both-host health, rotation rejection, fresh sign-in, old-client, integration and pending-work
  checks on fallback. Verify controls and restoration remain available without initiating a command.
  If incompatible, hold and forward-fix. Repeat D3 before reopening.
- Keep [iOS Release](../../cmd/ios-app/README.md#api-origin) on its existing origin until separately
  reviewed. Its release entitlement targets gridsquirrel.app while the API still targets the old
  host. Verify both archived bundles, clean install, upgrade, widget and native passkeys before
  shipping the new origin. Reverting a build setting cannot move installed clients.
- Repeat C2 and C5 and confirm C9 still applies. Verify five-minute sign-in and legacy coverage,
  delivery and recovery alerts. Keep all three Axiom monitors. Compare issued and redeemed transfers,
  nonce failures, mail and sign-in failures during pilot and at one week. Defer old Tesla retirement
  until remaining connections migrate and old MCP removal until grants migrate.

## Offline evidence

From the repository root in a non-login shell with Node 24+ and Ruby available, run

```sh
env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin node --test docs/operations/domain-cutover.test.mjs
env -i HOME=/var/empty PATH=/opt/homebrew/bin:/usr/bin:/bin ruby cmd/ios-app/release-origin-test.rb
```

The [matrix](domain-cutover.test.mjs) loads selected TypeScript helpers directly with synthetic
request shapes. It checks routing decisions, email origin, RP gating, consent selection, account
decisions, version comparisons and MCP resource selection. Ruby checks project and synthetic archive
origins. Neither executes middleware, database claims, signatures, delivery, grant refresh, app
binaries or hosted services. See [authentication contracts](../../Authentication.md#domain-move-and-carry-over)
and [launch verification](launch-verification.md) for the remaining evidence.
