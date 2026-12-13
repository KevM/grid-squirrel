# Full History Opt-In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The walk back to install runs only for sites someone has opted in, the opt-in is offered after 7 active days (the first at least 14 days ago), and both apps explain the gate where history runs out.

**Architecture:** The server counts active days on `Site`, works out one `HistoryAccess` state per site, and gates the backfill walk (TS `findSites`, the pg_cron gate, and old-range `POST /days` fills) on `history_opted_in_at` or an existing walk. The web dashboard render and a new iOS `POST /activity` call count days and return the state; both apps opt in through one route. The phone-driven deep-history walk on iOS is removed and its row becomes "Full History", driven by the server state.

**Tech Stack:** Next.js App Router + `pg` + Vitest (Postgres integration via `scripts/test-compact-history.sh`); SwiftUI + Swift Testing, XcodeGen (`project.yml`, so new Swift files need no project edits beyond `./generate.sh`).

**Spec:** `docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md`

## Global Constraints

- Gate: `active_days >= 7 AND first_active_on <= today - 14 days` (site-local dates). Constants `FULL_HISTORY_DAYS_NEEDED = 7`, `FULL_HISTORY_SETTLE_DAYS = 14`, `FULL_HISTORY_FREE_FILL_DAYS = 365`.
- State names exactly `covered`, `locked`, `available`, `loading`; blockers exactly `rate_plan`, `tesla`, `no_data`.
- Grandfathering: a site with a `SiteHistoryBackfill` row counts as opted in for the walk and for `/days`.
- Counted use: the signed-in web dashboard render (`src/app/site/[id]/page.tsx`) and iOS `POST /api/site/[id]/activity`. Never `/power`, widgets, Live Activities, TRMNL, MCP or crons.
- Migrations must not mention `pwusage_env` (`scripts/dev-copy-guards.test.ts`). Migrations are idempotent and their cron block is skipped when `cron.job` is missing.
- Copy follows `docs/voice-and-terms.md`: no exclamation marks, no "unlock"/"earn"/streak words, typographic apostrophes (’) as the rest of the UI uses. Exact strings are in Task 6 and must match on web and iOS.
- Public repo: placeholder site names/ids only (e.g. "Oakridge", `site-1`).
- Every task keeps tsc, `npm run lint` and the touched tests green; iOS tasks also keep `./lint.sh` (swiftformat --lint + swiftlint --strict) clean with zero compiler warnings.
- Keep `README.md` files of touched folders, `cmd/next-app/README.md`, `src/lib/history-archive/README.md`, `docs/operations/observability.md` and `cmd/ios-app/ARCHITECTURE.md` accurate in the task that changes the behaviour they describe.

## Review Focus

1. **A site with no time zone** (activity, state, opt-in): nothing is counted, `readHistoryAccess` returns `null`, routes answer 200 with `{ access: null }` and the apps show nothing. Test in Task 2 and Task 3.
2. **Shared sites with two members opening on the same day:** counted once. Test in Task 3 (two calls, same day → `active_days = 1`).
3. **Day boundary in the site's time zone, not UTC:** 23:30 and 00:30 site-local on consecutive dates count as two days even when UTC says one. Test in Task 3.
4. **Opt-in retried or posted in a non-`available` state** (double tap, stale screen): no change, no second event, current state returned. Test in Task 4.
5. **Web bill browsing to a period more than 365 days back without opt-in:** the fill answers 403 `FULL_HISTORY_NOT_ENABLED`, `DataSyncer` stops older slices quietly (no error banner, no retry loop). Test in Task 5.

---

### Task 1: Columns, shared walk prerequisites, and the gated walk

**Files:**
- Create: `cmd/next-app/db-migrations/<UTC timestamp>_full_history_opt_in.sql` (name from `date -u +%Y%m%d%H%M%S`)
- Create: `cmd/next-app/src/lib/full-history/walk-sql.ts`
- Modify: `cmd/next-app/src/lib/history-archive/backfill-history.ts` (`findSites`, ~line 317)
- Create: `cmd/next-app/src/lib/full-history/history-backfill-gate.postgres.test.ts`
- Modify: `cmd/next-app/src/lib/history-archive/backfill-history.postgres.test.ts`, `cmd/next-app/src/lib/history-archive/README.md`, `cmd/next-app/src/lib/full-history/README.md` (new, one paragraph per file in the folder)

**Interfaces:**
- Produces: columns `Site.first_active_on date`, `Site.last_active_on date`, `Site.active_days integer NOT NULL DEFAULT 0`, `Site.history_opted_in_at timestamptz`.
- Produces: `historyWalkDataSql(site = 's'): string` — `s.timezone IS NOT NULL` AND a non-`empty` `EnergyDayArchive` row AND (a `TariffEffectivePeriod` OR a current `Tariff`); the exact text now inline in `findSites`.
- Produces: `historyWalkOptedInSql(site = 's', backfill = 'b'): string` — `(s.history_opted_in_at IS NOT NULL OR b.site_id IS NOT NULL)`.
- Produces: SQL function `public.history_backfill_due(at timestamptz DEFAULT now()) RETURNS boolean`, `EXECUTE` revoked from PUBLIC/anon/authenticated and granted to `service_role` — the same selection as `findSites` (without `LIMIT`/`siteIds`), with the connection user read as `COALESCE(s.tesla_connection_user_id, s.user_id)` as in `20261212075316_cron_gate_backfill_and_check_users.sql`.

- [ ] **Step 1: Write the failing Postgres tests.** In `history-backfill-gate.postgres.test.ts` (copy the private-socket setup of `archive-schedule.postgres.test.ts`; apply the backfill migration, then the new one twice to prove idempotence), seed one site per case and assert both `findSites(now, { limit: 10 })` ids and `SELECT public.history_backfill_due($1)` agree:
  - `'skips a ready site nobody opted in'` → not found, due `false`.
  - `'walks a ready site once it is opted in'` (set `history_opted_in_at`) → found, due `true`.
  - `'keeps walking a site whose walk already started'` (unfinished `SiteHistoryBackfill` row, no opt-in) → found, due `true`.
  - `'needs a rate plan, a stored day and a usable connection'` → each missing one makes it not found and due `false`.
  - Add one mutation check in the style of #605's parity test: the function and `findSites` return the same id set over all seeded sites.
- [ ] **Step 2: Run** `cd cmd/next-app && bash scripts/test-compact-history.sh src/lib/full-history/history-backfill-gate.postgres.test.ts` → FAIL (missing migration/columns).
- [ ] **Step 3: Write the migration.** `ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS` the four columns; `CREATE OR REPLACE FUNCTION public.history_backfill_due`; inside `DO $$ BEGIN IF to_regclass('cron.job') IS NULL THEN RETURN; END IF; ... END $$` re-schedule `backfill-history-trigger` with the same schedule (`'4-59/10 * * * *'`), target and timeout as `20261212075316_…`, its `WHERE` becoming `target.url LIKE 'https://%/api/cron/backfill-history' AND public.history_backfill_due()`. Comment why (opt-in gate, link the spec).
- [ ] **Step 4: Implement** `walk-sql.ts` and use both fragments in `findSites` (behaviour otherwise unchanged).
- [ ] **Step 5: Run** the new test plus `src/lib/history-archive/backfill-history.postgres.test.ts` and `backfill-history.test.ts` → PASS. Existing `findSites` fixtures that expect a site to be found get `history_opted_in_at` set (update them, don't weaken assertions).
- [ ] **Step 6: Docs.** History-archive README: the walk runs only for opted-in or already-started sites, and the cron gate is `history_backfill_due()`. Commit `feat(history): walk back to install only for opted-in sites`.

### Task 2: History access state

**Files:**
- Create: `cmd/next-app/src/lib/full-history/history-access-contract.ts`
- Create: `cmd/next-app/src/lib/full-history/history-access.ts`
- Test: `cmd/next-app/src/lib/full-history/history-access.test.ts`, `cmd/next-app/src/lib/full-history/history-access.postgres.test.ts`

**Interfaces:**
- Consumes: Task 1 columns and `historyWalkDataSql`, `usableTeslaConnectionSql` (`src/lib/tesla-refresh-outcome.ts`), `siteHistoryStart` (`src/lib/site-history-start.ts`).
- Produces (contract, mirrored in Swift in Task 7):

```ts
export const FULL_HISTORY_DAYS_NEEDED = 7;
export const FULL_HISTORY_SETTLE_DAYS = 14;
export const FULL_HISTORY_FREE_FILL_DAYS = 365;
export type HistoryAccessState = 'covered' | 'locked' | 'available' | 'loading';
export type HistoryAccessBlocker = 'rate_plan' | 'tesla' | 'no_data';
export interface HistoryAccess {
  state: HistoryAccessState;
  activeDays: number;
  daysNeeded: number;            // FULL_HISTORY_DAYS_NEEDED
  availableOn: string | null;    // site-local YYYY-MM-DD; only when locked by the 14-day rule alone
  blockedBy: HistoryAccessBlocker | null; // never on covered
  historyStart: string;          // site-local YYYY-MM-DD
  loadedBack: string | null;     // oldest stored non-empty day, site-local YYYY-MM-DD
}
export interface HistoryAccessBody { version: 1; access: HistoryAccess | null }
```

- Produces: `resolveHistoryAccess(input: HistoryAccessInput): HistoryAccess` (pure) with `HistoryAccessInput = { today: string; historyStart: string; loadedBack: string | null; activeDays: number; firstActiveOn: string | null; optedIn: boolean; walkStarted: boolean; walkFinished: boolean; blockedBy: HistoryAccessBlocker | null }`.
- Produces: `readHistoryAccess(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<HistoryAccess | null>` — one query; `null` when the site is missing or has no time zone. `blockedBy` precedence: `tesla` (connection not usable) → `rate_plan` → `no_data`.

- [ ] **Step 1: Write failing unit tests** for `resolveHistoryAccess`, order of rules as the spec's table:
  - `'is covered once the walk finished or the stored history reaches its start'` → `covered`, `blockedBy: null`, even when `optedIn` is false.
  - `'is loading when opted in or already walking'` → `loading` (keeps `blockedBy` so the apps can say "after you reconnect").
  - `'stays locked with the day count until 7 active days'` → `{ state: 'locked', activeDays: 3, availableOn: null }`.
  - `'gives the date when only the 14-day rule is left'` → `firstActiveOn: '2026-12-01'`, `today: '2026-12-10'`, 7 days → `availableOn: '2026-12-15'`.
  - `'stays locked with the blocker when the walk could not start'` → `blockedBy: 'rate_plan'`.
  - `'is available when qualified and unblocked'` → `available`.
- [ ] **Step 2: Run** `npx vitest run src/lib/full-history/history-access.test.ts` → FAIL.
- [ ] **Step 3: Implement** the contract and `resolveHistoryAccess`. Date math with `Temporal.PlainDate`.
- [ ] **Step 4: Write the Postgres test** for `readHistoryAccess`: seeds a ready site → `available` once columns say qualified; `tesla` blocker for a `reconnect_required` user; `no_data` with only `empty` archive rows; `null` for a site with `timezone NULL`; `loadedBack` in site-local date for a `day_start` stored at local midnight.
- [ ] **Step 5: Implement** `readHistoryAccess`; run both test files → PASS. Commit `feat(history): work out a site's full-history access`.

### Task 3: Counting active days (web render + `POST /activity`) and starting the scan

**Files:**
- Create: `cmd/next-app/src/lib/full-history/site-activity.ts`
- Create: `cmd/next-app/src/app/api/site/[id]/activity/route.ts`
- Modify: `cmd/next-app/src/app/site/[id]/page.tsx` (after the existing session/membership checks)
- Test: `cmd/next-app/src/lib/full-history/site-activity.postgres.test.ts`, `cmd/next-app/src/app/api/site/[id]/activity/route.test.ts`, `cmd/next-app/src/app/site/[id]/page.test.ts`

**Interfaces:**
- Consumes: `readHistoryAccess` (Task 2), `HistoryOnboardingRepo.ensureActive(siteId, checkedUntil)` (already `ON CONFLICT DO NOTHING`, so an existing row is left alone).
- Produces: `recordSiteActivity(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<boolean>` — the spec's `UPDATE` with `$2` = site-local today; `true` when a day was counted; no-op (`false`) without a time zone.
- Produces: `touchSiteActivity(siteId: string, now = new Date()): Promise<HistoryAccess | null>` — counts the day; on a counted day calls `ensureActive(siteId, today)`; then returns `readHistoryAccess`. Failures of the count or the scan start are logged (`warn`, `site.activity.failed`) and never fail the caller.
- Produces: `POST /api/site/[id]/activity` → `200 HistoryAccessBody`; same guards as `onboarding/step/route.ts` (cross-origin 403, `verifySiteAccess` 401, missing site 404), `Cache-Control: private, no-store, max-age=0`, `observeRoute('/api/site/[id]/activity', …)`, no success event.

- [ ] **Step 1: Write failing Postgres tests** (`site-activity.postgres.test.ts`):
  - `'counts a site-local day once, however often it is opened'` → two calls same local day → `active_days = 1`, `first_active_on = last_active_on`.
  - `'counts by the site's calendar, not UTC'` (Review Focus 3) → `America/Chicago`, 23:30 and next-day 00:30 local → `active_days = 2`.
  - `'counts nothing without a time zone'` (Review Focus 1).
  - `'starts the solar layout scan on a counted day and leaves an existing scan alone'` → no row → `SiteHistoryOnboarding` row `active`; a `finished` row stays `finished`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `site-activity.ts`. **Step 4: Run** → PASS.
- [ ] **Step 5: Write failing route tests** (`activity/route.test.ts`, mock `touchSiteActivity` and `verifySiteAccess` as `onboarding/step` tests do): 401 without access, 403 cross-origin, 200 `{ version: 1, access }`, 200 `{ version: 1, access: null }` for a site without a time zone. Implement the route; run → PASS.
- [ ] **Step 6: Web render.** In `page.tsx`, call `touchSiteActivity(id)` only on the signed-in dashboard path (not on `SignInRequired`, not for other tabs' pages) and keep its result for Task 6 (`historyAccess` variable passed down). Add a `page.test.ts` case `'counts a visit only for a signed-in viewer'`. Run → PASS.
- [ ] **Step 7: Docs + commit.** `docs/operations/observability.md`: the activity route and `site.activity.failed`. `cmd/next-app/README.md`: what counts as an active day. Commit `feat(history): count active days and start the solar scan on first use`.

### Task 4: Opting in

**Files:**
- Create: `cmd/next-app/src/lib/full-history/opt-in.ts`
- Create: `cmd/next-app/src/app/api/site/[id]/history/opt-in/route.ts`
- Test: `cmd/next-app/src/lib/full-history/opt-in.postgres.test.ts`, `cmd/next-app/src/app/api/site/[id]/history/opt-in/route.test.ts`

**Interfaces:**
- Consumes: `readHistoryAccess` (Task 2).
- Produces: `optInFullHistory(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<HistoryAccess | null>` — when the state is `available`, `UPDATE "Site" SET history_opted_in_at = $2 WHERE id = $1 AND history_opted_in_at IS NULL`; logs `site.history.opted-in` (`info`, `{ siteId, activeDays }`) only when a row changed; returns the re-read state.
- Produces: `POST /api/site/[id]/history/opt-in` → `200 HistoryAccessBody`, guards as Task 3's route.

- [ ] **Step 1: Write failing Postgres tests:** `'opts in an available site and starts loading'` → state `loading`, column set; `'changes nothing in any other state'` (Review Focus 4) → locked and covered sites untouched, state returned; `'a retry neither moves the opt-in time nor logs twice'` (spy `logEvent`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Route tests** (401/403/200) and the route; run → PASS.
- [ ] **Step 6:** observability.md gets the route and `site.history.opted-in`. Commit `feat(history): let engaged users opt in to their full history`.

### Task 5: Gate old fills on `POST /days`, and let the web sync stop quietly

**Files:**
- Modify: `cmd/next-app/src/app/api/site/[id]/days/route.ts` (`fillDays`, after `historyStart` is known)
- Create: `isFullHistoryEnabled` in `cmd/next-app/src/lib/full-history/opt-in.ts`
- Modify: `cmd/next-app/src/lib/data-sync-client.ts` (`runSyncStep`, `SyncStepResult`, `runDataSync`)
- Test: `cmd/next-app/src/app/api/site/[id]/days/route.test.ts`, `cmd/next-app/src/lib/data-sync-client.test.ts`

**Interfaces:**
- Produces: `isFullHistoryEnabled(db: Pick<Pool, 'query'>, siteId: string): Promise<boolean>` — `history_opted_in_at IS NOT NULL OR` a `SiteHistoryBackfill` row exists.
- Produces: fill refusal `403 { error: 'Your full history loads after you choose Load history.', code: 'FULL_HISTORY_NOT_ENABLED' }` when the Tesla import would start before `today - FULL_HISTORY_FREE_FILL_DAYS` (compare the clamped `importFrom`, so a slice wholly before `historyStart` still answers `complete` without Tesla) and `isFullHistoryEnabled` is false. Check before any Tesla client is created.
- Produces: `SyncStepResult.notEnabled: boolean`.

- [ ] **Step 1: Failing route tests:** `'refuses a fill reaching more than 365 days back until the site opts in'` → 403 with the code and no Tesla client created; `'fills it once opted in or already walking'`; `'still fills the last 365 days for everyone'`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Failing client test** (Review Focus 5): `'stops older slices quietly when full history is not enabled'` → a 403 with that code gives `notEnabled: true`, `runDataSync` makes no further older requests and reports no error status. Implement; run → PASS.
- [ ] **Step 6:** `cmd/next-app/README.md` (days route section) notes the 365-day free fill. Commit `feat(history): keep fills older than a year behind the opt-in`.

### Task 6: Web offer, gate lines and settings entry

**Files:**
- Create: `cmd/next-app/src/lib/full-history/full-history-copy.ts` + `full-history-copy.test.ts`
- Create: `cmd/next-app/src/components/site/full-history/FullHistoryCard.tsx` (client), `FullHistoryNote.tsx`
- Modify: `cmd/next-app/src/app/site/[id]/page.tsx` (card below `<SolarOnboardingBanner siteId={id} />`, ~line 342), `src/components/site/HistoryView.tsx` / `HistoryTab.tsx` (note where the oldest stored day is reached), `src/components/site/solar-analysis/SavingsResults.tsx` (note when coverage starts after install), `src/components/site/SettingsView.tsx` + `src/lib/site-settings.ts` (new section id `full-history`), `src/app/site/[id]/settings/page.tsx` (reads `readHistoryAccess`)
- Test: component tests next to each component, following the existing Testing Library style

**Interfaces:**
- Consumes: `HistoryAccess` (Task 2), `POST /api/site/[id]/history/opt-in` (Task 4).
- Produces: `fullHistoryCopy(access: HistoryAccess, installed: string): { title?: string; body?: string; line: string | null; reason: string; action: 'load' | 'reconnect' | 'rate_plan' | null }` — exact strings, `{…}` formatted `MMM YYYY` / `MMM D, YYYY` in en-US from site-local dates:
  - available: title `Load your full history`; body `Bring in your energy history back to {Mar 2023}, so Savings and Payback cover every year. It loads in the background over a few hours.`; action `load`, button label `Load history`.
  - loading: line `Loading history, back to {Mar 2024} so far.` (`Loading history.` without `loadedBack`); with `blockedBy: 'tesla'`: `Your full history loads after you reconnect Tesla.`
  - locked by days: `Your full history loads once you’ve used PWUsage on 7 days. {n} so far.`
  - locked by the 14-day rule: `Your full history is available from {Dec 15, 2026}.`
  - `rate_plan`: `Add your rate plan to load your full history.` (action `rate_plan`, links to `siteSettingsHref(siteId, <rate plan section>)`); `tesla`: `Your full history loads after you reconnect Tesla.` (action `reconnect`); `no_data`: line `null`.
  - covered: line `null`.
  - reason (settings entry only): `PWUsage is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in.`
- Dismissal: `localStorage` key `pwusage:full-history-offer-dismissed:<siteId>` hides only the dashboard card's `available` offer; the settings entry and notes ignore it.

- [ ] **Step 1: Failing copy tests**, one per bullet above, asserting the exact strings.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `fullHistoryCopy`. **Step 4: Run** → PASS.
- [ ] **Step 5: Failing component tests:** card shows the offer and posts the opt-in then `router.refresh()`; dismiss hides it and persists; `locked` and `covered` render nothing on the dashboard; the note renders the locked line in the history view and Savings panel and becomes the Load button at `available`; settings entry shows line + reason.
- [ ] **Step 6: Implement** components and wire them (style like `SolarOnboardingBanner`, theme vars `bg-bg-base`/`text-foreground`, no hard-coded colours). **Step 7: Run** the component tests and `page.test.ts` → PASS.
- [ ] **Step 8:** `cmd/next-app/README.md` (site page section). Commit `feat(web): offer and explain the full history`.

### Task 7: iOS contract and API

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/HistoryAccess.swift`
- Create: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+FullHistory.swift`
- Modify: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+Conformances.swift`, demo APIs (`PWUsage/Demo/DemoAPI*.swift`: return a `covered` access), `PWUsageCore/SharedModels/README.md`
- Test: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/HistoryAccessTests.swift` (match the package's existing test folder name)

**Interfaces:**
- Mirrors Task 2's contract (a comment names `src/lib/full-history/history-access-contract.ts`; change both in the same PR):

```swift
public struct HistoryAccess: Decodable, Equatable, Sendable {
    public enum State: String, Decodable, Sendable { case covered, locked, available, loading }
    public enum Blocker: String, Decodable, Sendable { case ratePlan = "rate_plan", tesla, noData = "no_data" }
    public let state: State
    public let activeDays: Int
    public let daysNeeded: Int
    public let availableOn: String?
    public let blockedBy: Blocker?
    public let historyStart: String
    public let loadedBack: String?
}
public protocol FullHistoryAPI: Sendable {
    func recordSiteActivity(siteID: String) async throws -> HistoryAccess?
    func optInFullHistory(siteID: String) async throws -> HistoryAccess?
}
```

- [ ] **Step 1: Failing decode tests:** a full body `{ "version": 1, "access": {...} }` with `rate_plan`; `access: null` → `nil`; an unknown `state` fails decoding (no silent default).
- [ ] **Step 2: Run** `cd cmd/ios-app/Packages/PWUsageCore && swift test --filter HistoryAccessTests` → FAIL. **Step 3: Implement** (decode the `{version, access}` envelope inside the API methods via `MobileContractDecoder.make()`, POST through `makeSiteURL(siteID:suffix:)` with suffixes `activity` and `history/opt-in`). **Step 4: Run** → PASS.
- [ ] **Step 5:** `./lint.sh` clean. Commit `feat(ios): full history access contract and API`.

### Task 8: iOS Full History model replaces the phone walk

**Files:**
- Create: `cmd/ios-app/PWUsage/State/Solar/FullHistoryModel.swift`
- Modify: `cmd/ios-app/PWUsage/State/Solar/SiteHistoryLifecycle.swift` (holds `fullHistory: FullHistoryModel?`; `live(api: any FullHistoryAPI)`), its callers in `PWUsage/App/` (drop `resumePaused`; after a Tesla reconnect call `fullHistory.refresh()`), `PWUsage/Authentication/SolarSessionCleanup.swift` (drop the deep-history store), `PWUsage/Authentication/AppLaunchMaintenance.swift` (add `"SiteDeepHistory"` to `removeRetiredSolarFiles`)
- Delete: `PWUsage/State/Solar/SiteDeepHistory.swift`, `SiteDeepHistoryModel.swift`, `SiteDeepHistoryStore.swift`, `SiteDeepHistoryEnvironment.swift`, `PWUsageTests/SiteDeepHistoryModelTests.swift`, `SiteDeepHistoryTests.swift`, `SiteDeepHistoryTests+YearFiles.swift`; then `fillSiteDays`, `SiteDaysFillAPI`, `SiteDaysFill(Error)` and `SolarHistoryStore.merge(_ fill:)` if the build shows no remaining caller
- Test: `cmd/ios-app/PWUsageTests/FullHistoryModelTests.swift`, update `SiteHistoryLifecycleTests.swift`, `AppLaunchMaintenanceTests.swift`

**Interfaces:**
- Consumes: `FullHistoryAPI`, `HistoryAccess` (Task 7).
- Produces:

```swift
@MainActor @Observable final class FullHistoryModel {
    private(set) var access: HistoryAccess?
    private(set) var isOptingIn: Bool
    init(api: any FullHistoryAPI, now: @escaping () -> Date = Date.init, calendar: Calendar = .current)
    func activate(scope: SolarForecastSiteScope) async   // POST activity
    func refresh() async                                 // POST activity for the current scope, ignoring the throttle
    func optIn() async                                   // POST opt-in; access becomes the answer
    func end()                                           // sign-out: no scope, access nil
}
```

- `activate` skips the network when the last success for that site was within 15 minutes on the same local day (in memory only; a relaunch always calls). A different site clears `access` before calling. Errors keep the last `access`.

- [ ] **Step 1: Failing tests** (`FullHistoryModelTests`, a fake `FullHistoryAPI` counting calls): `'activation records activity and keeps the state'`; `'a second activation within 15 minutes on the same day makes no call'`; `'a new local day or another site calls again'`; `'opt-in replaces the state with the answer'`; `'a failed call keeps the last state'`; `'sign-out clears the state'`. Lifecycle test: `activate(scope:)` forwards to the model; no walk runs.
- [ ] **Step 2: Run** `cd cmd/ios-app && PWUSAGE_TEST_TIMEOUT_SECONDS=120 ./run-tests.sh --quick` → FAIL (types missing).
- [ ] **Step 3: Implement** the model, rewire the lifecycle and app callers, delete the walk files, `./generate.sh`.
- [ ] **Step 4: Run** `./run-tests.sh --quick` → PASS; `./lint.sh` clean; no compiler warnings.
- [ ] **Step 5:** `cmd/ios-app/ARCHITECTURE.md`: deep history is the server's, gated by the opt-in. Commit `refactor(ios): drive Full History from the server and remove the phone walk`.

### Task 9: iOS Full History row, accessory and Savings coverage

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/SolarSystem/FullHistoryPresentation.swift` (replaces `SiteDeepHistoryPresentation.swift`, deleted)
- Modify: `Views/SolarSystem/SiteDeepHistoryAccessory.swift` → rename `FullHistoryAccessory.swift`; `Views/SolarSystem/SolarHealthSection.swift` (`OlderHistoryControls` → `FullHistoryControls`), `SolarSystemView.swift`, `SolarSystemView+Health.swift`, `SolarSystemSavingsSection.swift`, `SolarSystemPaybackSection.swift`, `SavingsHistoryCoverageRows.swift`, `Models/Savings/SavingsHistoryCoverage.swift`, `Navigation/AppTabView.swift`, `Views/Settings/SettingsView.swift`
- Test: `PWUsageTests/FullHistoryPresentationTests.swift`, update `SavingsHistoryCoverageTests.swift`

**Interfaces:**
- Consumes: `FullHistoryModel` (Task 8).
- Produces: `struct FullHistoryPresentation: Equatable { enum Action: Equatable { case load, reconnectTesla, addRatePlan }; static let title = "Full History"; let statusLine: String; let reason: String?; let action: Action?; let accessoryDetail: String; init(access: HistoryAccess, installed: String?) }` with the exact strings of Task 6 (`statusLine` takes the card body at `available`; `covered` keeps today's `All available history is loaded, back to {Mar 3, 2023}.`; `reason` shown in the row's detail while `locked`).
- `SavingsHistoryCoverage.init(firstStoredDay: Date?, fullHistory: HistoryAccess?)`; its action type becomes `FullHistoryPresentation.Action`.
- Accessory: shown while `loading`, and at `available` until dismissed or acted on; dismissal stored in `UserDefaults` key `fullHistory.offerDismissed.<siteID>`. `.addRatePlan` opens the rate plan setup, `.reconnectTesla` the existing reconnect action, `.load` calls `optIn()`.

- [ ] **Step 1: Failing presentation tests**, one per state/blocker, asserting the exact strings and actions; coverage tests updated to the new init.
- [ ] **Step 2: Run** `./run-tests.sh --quick` → FAIL. **Step 3: Implement** and rewire the views. **Step 4: Run** → PASS; `./lint.sh` clean; zero warnings.
- [ ] **Step 5:** Commit `feat(ios): Full History row offers and explains the opt-in`.

### Task 10: Whole-branch verification and draft PR

- [ ] **Step 1:** `cd cmd/next-app && npm run typecheck && npm run lint && bash scripts/test-compact-history.sh && npm run build` → all pass (the PG script runs the full suite).
- [ ] **Step 2:** `cd cmd/ios-app && ./lint.sh && ./run-tests.sh` (default Debug) → pass, zero warnings.
- [ ] **Step 3:** Grep the branch for `Older History`, `SiteDeepHistory`, `pwusage_env` in migrations, and personal site names → none.
- [ ] **Step 4:** Push `full-history-opt-in` and open a draft PR (body: summary, deploy notes — the migration re-schedules `backfill-history-trigger`; 52 started walks continue; iOS device check of the Full History row with `open …/cmd/ios-app/PWUsage.xcodeproj`).
