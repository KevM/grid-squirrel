# Disconnected Tesla implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let authorized users browse saved readings and manage Home rate plans without Tesla, then safely expire only eligible readings.

**Architecture:** Separate account ownership, viewer permissions and home collection state. Keep Site as the stable Home, SiteMember as the access record and a separate per-account resource mapping for Connections. Preserve the existing Home rate timeline. Roll out expiry separately with a disabled-by-default worker.

**Tech Stack:** Next.js, TypeScript, PostgreSQL, Vitest, SwiftUI, Swift Testing, WidgetKit, TRMNL and the existing archive and transactional email services.

---

Read the [design](../specs/2026-12-16-disconnected-tesla-design.md), [authentication rules](../../../Authentication.md), [tariff rationale](../../../DesignDecisions.md#2-append-only-tariff-versioning), both app guides and the README files for touched directories. Base on #640 as merged in 7682d4f9. Paths below start at cmd/next-app/src unless otherwise stated. Use the next available timestamp for each migration in cmd/next-app/db-migrations.

For each numbered task, add the listed regression first. From cmd/next-app run `npm run test:compact -- <test path starting with src/>` and verify the new assertion fails for the intended reason. Use the local test database for PostgreSQL suites and verify they execute. Implement one behavior at a time, rerun to green, then commit each task separately. Keep the new experience behind the accounts switch until server permissions and client tests pass.

### 0. Sequence around the domain and account launch

- [ ] Before cutover, inventory existing shared Sites, membership mappings and any trustworthy creation evidence. Check counts and durable IDs again after migration. Preserve available provenance in protected storage without credentials. For new Homes record the creating account independently of refresh failover as early as practical. Neither the first remaining member nor the current connection proves who should administer a legacy Home. Require verified resolution for ambiguous cases.
- [ ] Finish the production domain and accounts rollout separately. Verify legacy session carry-over, email confirmation, passkeys, iOS release sign-in and reconnect, TRMNL confirmation and both Tesla grant clients. Check returning users retain the same Home IDs and history. Start membership rollout once these flows are stable. No need to wait for every dormant user to return or for old grants to retire.
- [ ] Before enabling invitations, test an email-only B accepting a Home invite and then connecting Tesla on web and iOS. Today lib/accounts/account-fold.ts treats SiteMember as nonempty and app/auth/tesla-callback/route.ts limits account creation accordingly. Attach a previously unclaimed new provider identity to B without replacing B’s account or losing membership. For a login already tied to another account, preserve refusal and provide verified recovery. Never loosen the empty-account check to merge two accounts with data. Cover the reverse order, stale sessions and concurrent invite acceptance in the callback and account-fold tests.
- [ ] Preserve the [existing Tesla identity protections](../../../DesignDecisions.md#one-account-per-tesla-login-temporary). Separate the provider grant from its Home resource mappings so a single grant can supply multiple Homes without copying credentials. Keep new membership behavior independently switchable from ACCOUNTS_SIGN_IN. Test existing clients before allowing a membership with no Tesla mapping.

### 1. Establish Home identity and permissions

- [ ] Extend lib/site-membership-postgres.test.ts with Home H, Admin A using Tesla 1001 and conditional B using 2002. Assert one timeline and stable H through failover, re-invite, disconnection and account deletion. Test ownership change and unverified overlap separately.
- [ ] Add migrations for SiteMember role, basis, verification expiry, suspension and confirming Admin. Store removal decisions separately by Home and account so deleting a membership or remapping a Tesla ID cannot erase the block. Permit membership without a provider ID. Assign the creator of a new Home explicit Admin access.
- [ ] Inventory legacy Homes. Neither Site.user_id nor tesla_connection_user_id proves administration since both can change on failover. Backfill only proven roles, leave Tesla-derived joins conditional, resolve ambiguous administrators before enabling automatic joins and never send historical join emails. Rehearse migrations twice on a scrubbed copy.
- [ ] Introduce SiteConnection for Home, credential owner, provider, external resource ID and grant reference. Backfill from SiteMember without copying secrets. Dual-write and compare reads in lib/site-repo.ts, lib/user-repo.ts and lib/tesla-client-factory.ts before switching. Test same hardware with different member IDs, new independent Site IDs and failover without role changes. Keep existing Tesla lookup compatible until all consumers migrate.

### 1a. Discover members and notify admins

- [ ] In lib/site-membership-service.test.ts exercise verified overlap, inconclusive verification, ownership change, existing explicit membership, blocked rediscovery and concurrent joins. Update lib/site-membership-service.ts and lib/site-membership-join-repo.ts to lock and recheck the decision, create conditional Membership immediately and enqueue a single join event atomically. Keep a healthy connection selected.
- [ ] Add lib/membership-notices.ts and membership-notices.test.ts. Deliver the design’s Review members email through lib/email/send-email.ts once per join event and current Admin. Recheck recipients and current state before delivery. Test duplicate callbacks, retries, departed Admins, a non-admin connection owner and failed email. Retry failed delivery and surface it operationally. Keep the in-app event visible independent of delivery.
- [ ] Persist a bounded verification deadline using the existing reconciliation cadence. In lib/site-repo.ts and lib/user-repo.ts distinguish confirmed loss, temporary error, changed Tesla ID, explicit membership and Admin removal. Suspend conditional access immediately on disconnect or confirmed loss. Test expiry during an outage and fresh verification on return. Never let reconciliation delete explicit membership or bypass a removal.

### 1b. Share and administer a Home

- [ ] Add app/api/site/[id]/members/route.ts and route.test.ts plus lib/home-membership.ts and home-membership.postgres.test.ts. Implement list, invite, accept, confirm, remove, leave and accepted Admin transfer. Require current Home role, same-origin mutations, expiring single-use invitations bound to verified email and an audit event. Recheck membership version under lock. Reject stale confirmation, cross-home requests and privilege escalation. GET never mutates.
- [ ] Link app/site/[id]/settings/page.tsx to settings/members/page.tsx. Show conditional and explicit status, Admin actions, confirmation consequences, invitation acceptance and a removal confirmation. Test the email deep link, signed-out return, no-action default, Admin readmission and a new invited account without Tesla. Expose the authenticated Members page from iOS settings.
- [ ] In lib/account-deletion-service.ts and lib/account-deletion-repo.ts enforce Home deletion permissions. Test Admin transfer, no successor, last member, remaining conditional member, recovery and replacement connections in lib/account-deletion-postgres.test.ts. Revoke removed members’ access immediately and isolate outstanding Battery Saver restoration from general access.
- [ ] Keep lib/tariff-timeline-repo.ts and lib/tariff-repo.ts Home-scoped. In lib/tariff-timeline-repo-postgres.test.ts and app/api/site/[id]/tariffs/route.test.ts verify Member reads, Admin-only edits without readings, preserved versions after author departure, explicit deletion and conflicting reconnect imports. Add no personal plan storage.

### 2. Separate access from collection

- [ ] Create lib/home-access.test.ts and lib/home-access.ts. Cover signed out, unconfirmed, never connected, legacy missing subject, intentional disconnect, confirmed revocation, transient error, repaired shared connection, removed member and expired readings. Use this minimum result per authorized home.

```ts
type HomeAccess = {
  teslaConnection: 'never-connected' | 'connected' | 'disconnected' | 'revoked' | 'unknown'
  measurements: Partial<Record<'solar' | 'home' | 'grid' | 'battery', {
    sourceId: string
    state: 'updating' | 'delayed' | 'stopped'
    lastSample: string | null
  }>>
  canUseSolarLayout: boolean
  readings: 'available' | 'expired' | 'empty'
  role: 'admin' | 'member'
  basis: 'explicit' | 'tesla'
  lastVisibleSample: string | null
  canEditHomePlan: boolean
  canControl: boolean
}
```

- [ ] Resolve verified membership before reading data. Repair eligible shared connections through lib/site-repo.ts. Enforce role and basis in lib/auth-checks.ts. Suspended or removed users get no Home data, even with an old session. Invalidate cached access on membership changes.
- [ ] Exercise lib/reauth.test.ts and app/api/auth/status/route.test.ts. Update lib/reauth.ts, lib/auth-required-client.ts, app/page.tsx and app/products/page.tsx to allow saved access without relaxing session, confirmed email or first-connect requirements. Preserve old behavior with accounts off.
- [ ] Add cross-member tests in app/api/site/[id]/days/route.test.ts and app/api/site/[id]/tariffs/route.test.ts. Apply permissions before aggregation, ETag generation and cache reads. Inventory callers with `rg -n 'verifySiteAccess|requiresTeslaReconnect|resolveReauthReason' src`. Cover bill summaries, archives, exports, AI tools and integration tokens. Deny live controls and Tesla sync server-side. Keep restricted viewers out of shared edits.

### 3. Web experience and Battery Saver

- [ ] Extend components/account/TeslaDisconnect.test.tsx and lib/user-repo-disconnect.postgres.test.ts. Preserve #640’s 423 guard for active starts and missing restore alternatives. Test end, failed restoration, successful retry, duplicate disconnect and a healthy alternate member. Never clear credentials on a blocked attempt.
- [ ] Update components/account/TeslaDisconnect.tsx and app/account/page.tsx. List affected homes, link to Battery Saver and Home rate plans, and distinguish intentional loss from unexpected revocation. Retain consent revocation and account deletion. Only display expiry promises when enabled.
- [ ] Add components/account/HomeConnectionNotice.tsx and matching .test.tsx in app/site/[id]/layout.tsx via lib/site-store/load-site-store-initial.ts. Test an open tab losing access, local timestamps, missing samples and reconnect before fresh data. Clear unauthorized cached state on changes.
- [ ] Exercise app/site/[id]/page.test.ts. Update page.tsx and live, usage, analysis and settings entry points. Render saved days, partial totals and gaps. Suppress stale power flow, dependent forecasts, Smart Shift and alerts. Verify real zeroes survive. Audit scheduled actions and fail closed on missing authority.

### 4. Native clients and displays

- [ ] Extend app/api/mobile/session/route.test.ts and route.ts with additive access information. Keep older clients safely gated. For changes to the power response update lib/mobile-dashboard-contract.ts and cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/MobileLiveContract.swift together.
- [ ] From cmd/ios-app add tests in PWUsageTests/PWUsageAppModelGateTests.swift and PWUsageTests/DashboardCoordinatorTests+Reconnect.swift. Run `./run-tests.sh --quick PWUsageAppModelGateTests`. Update PWUsage/App/PWUsageAppModel+Gate.swift, PWUsage/Navigation/AppTabView.swift and PWUsage/State/Home/DashboardCoordinator+Refresh.swift. On foreground refresh access before presenting cached data. Test offline timestamps, deep links, account plan access, expiry and recovery.
- [ ] Update Shared/TodayEnergyWidgetRefresh.swift and PWUsageWidgets/TodayEnergyWidget.swift plus TodayEnergyMetricWidget.swift. Test old timeline entries, redaction, shortcuts and disabled controls. Verify both widget sizes in the simulator.

### 4a. Preserve useful TRMNL sections without Tesla

- [ ] Start in app/api/trmnl/markup/route.test.ts. Combine the existing cached forecast and reconnect fixtures for both device poll and preview. With no Tesla tokens and no measured rows, assert a solar forecast series, attribution, no fabricated measurements, no Tesla refresh and no full-screen QR. Cover chart disabled, removed member and access to a restricted layout.
- [ ] Keep the existing nonblocking getSolarForecastForSite call in app/api/trmnl/markup/route.ts independent of Tesla refresh. In lib/solar-forecast-service.ts and lib/solar-forecast-repo.ts verify demand refresh with an active owner, saved layout and no Tesla connection. Test empty actuals and expired corrections in lib/solar-forecast-service.test.ts. Audit listDueSiteIds and site loading for reliance on the Tesla connection user. Preserve active-account, demand and layout checks.
- [ ] Create lib/trmnl/availability.ts and availability.test.ts. Map authorized inputs and configured sections to renderable sections, missing values and recovery action. Use fixtures for solar-only Enphase, battery-only FranklinWH, overlapping solar sources, no Tesla subject, repaired shared homes and mixed freshness. Use existing source selection where available. Keep vendor checks out of rendering.
- [ ] Pass that result through lib/trmnl/types.ts, lib/trmnl/components.ts and lib/trmnl-renderer.ts. Reuse lib/trmnl/sections/energy-chart.ts and lib/trmnl/charts.ts with an empty measured series. Verify forecast-only axes, legend, no false zeroes, reflow and last-reading timestamps across all layouts. Isolate failed data reads so unavailable live or billing inputs cannot discard an authorized forecast.
- [ ] In the markup route reserve getQrResponse for setup, plugin authentication, email confirmation or an authorization failure blocking every useful configured section. Test decoded /continue target /account, signed-out scan, legacy routing with accounts off, weather failure, night, recovery and a working non-Tesla display. No credentials in the URL. Update TRMNL documentation and preview fixtures.

### 5. Retention clock and communications

- [ ] Create lib/reading-retention.test.ts and lib/reading-retention.ts. Test Aug 31 to Feb 28/29, exact boundaries, stale revocations, outages, reconnection, new membership, active non-Tesla measurement source, forecast-only demand, missing timestamps and repeated activity. Implement the design’s UTC rule.

```text
start = max(policy effective time, continuous loss start, last membership change, latest activity across current members)
earliest expiry = add six calendar months with end-of-month clamping to start
eligible time = max(earliest expiry, first delivery + 30 days, final delivery + 7 days)
```

- [ ] Migrate account activity and per-home expiry episodes with generation, deadline, per-recipient delivery IDs and hold reason. Record confirmed foreground interaction and sign-in. Exclude background requests. Invalidate pending work transactionally on activity, reconnect or membership changes.
- [ ] Add lib/reading-notices.ts and lib/reading-notices.test.ts using lib/email/send-email.ts and lib/email/delivery-events.ts. Deduplicate by episode, recipient and notice type. Use the latest required delivery for each deadline. Hold shared expiry until all members qualify and receive both notices. Test delayed delivery, bounces, rescheduling and cancellation. A confirmed unexpected loss gets one recovery email. Intentional disconnect gets none.
- [ ] Add authenticated Keep my readings and download actions to app/account/page.tsx. Test GET/prefetch has no side effects, same-origin POST resets eligibility and exports respect access and coverage. Update app/privacy/page.tsx and docs/operations/email.md before activation.

### 6. Expire readings safely

- [ ] Create lib/expire-readings.postgres.test.ts. Seed hot and archived days, derived caches, jobs, plans and another home. Assert dry run changes nothing. Exercise membership, Battery Saver, ingestion, sign-in and reconnect races at the deletion boundary.
- [ ] Implement lib/expire-readings.ts with a bounded queue. Lock account and home, recheck generation, delivery and guard conditions, invalidate stale writers, detach only eligible reading records and enqueue exact archived object versions in one transaction. Never invoke account deletion or orphan the home. Audit foreign keys before enabling writes.
- [ ] Adapt lib/history-archive/post-delete-sweep.ts for idempotent, generation-specific cleanup. Test failed object deletion, retry after reconnect and replacement objects. Clear actuals-derived forecast caches, preserve layout, verify forecast regeneration without readings, reset coverage and test opt-in reimport against retained rates in lib/history-archive/backfill-history.postgres.test.ts. Document backup restore suppression.
- [ ] Add app/api/cron/reading-retention/route.ts and route.test.ts with cron authentication, separate off/report/notice/delete modes and a daily schedule. Document counts, hold reasons, retry procedures and emergency disable in docs/operations/observability.md. Turning deletion off must stop queued destructive work too.

### Release checks

- [ ] From cmd/next-app run `npm run lint`, `npm run typecheck`, `npm run test:compact` with local PostgreSQL and `npm run build`. From cmd/ios-app run `./lint.sh`, `./run-core-tests.sh` and `./run-tests.sh`. Require clean builds, passing suites and executed database cases.
- [ ] Walk the design’s December-to-April example on web and iOS, then simulate expiry and reconnect. Test A and B with different Tesla IDs, no Admin response, explicit confirmation, removal followed by rediscovery, revoked access, Battery Saver and a physical QR scan. Confirm no old readings leak and Admins can correct rates without rewriting prior versions.
- [ ] Update Authentication.md and affected READMEs. Release Home permissions, sharing and saved access first. Review dry-run candidates, privacy promises and Tesla terms before announcing prospective retention. Require a full six-month window and both notices. Keep deletion off until reviewed. Remove the TODO only after rollout.
