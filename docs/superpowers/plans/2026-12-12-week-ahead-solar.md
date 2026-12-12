# Week-ahead Solar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the phone's solar forecast to a full week. Add a "later days" correction group,
weight Smart Shift's days 4–7, and show the week as a Home card that opens future days on the day
screen.

**Architecture:** One Open-Meteo batch on the phone now keeps hours through day +7. The shared
PWUsageCore correction gains a third group (`laterDays`), and the web picks it up through Wasm plus
one more history cohort. Smart Shift's `FlowModel` mixes forecast and history by local day. A pure
`WeekSolarOutlook` model drives a new Home card. `DayChartModel` learns to build future days.

**Tech Stack:** Swift 6 / SwiftUI / Swift Charts / Swift Testing (PWUsageCore), PWUsageCore compiled
to Wasm, Next.js + Postgres (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-12-week-ahead-solar-design.md`

## Global Constraints

- iOS asks for `past_days=2`, `forecast_days=9`. The web stays at 4 (`cmd/next-app/src/lib/open-meteo-client.ts`).
- One Open-Meteo call per refresh, through the existing ledger and backoff. No new server work beyond the `later_days` cohort.
- Smart Shift forecast weight by site-local day from now: days 1–3 `1.0`, days 4–5 `0.75`, days 6–7 `0.5`, history only after the 7-day window.
- Correction groups: lead ≤ 0 `sameDay`, lead 1 `dayAhead`, lead ≥ 2 `laterDays`. `laterDays` with no samples is identity, **never** `dayAhead`.
- Usual daily use = median daily home kWh over the last 28 complete site-local days from on-device history. Hidden under 7 days.
- iOS: `./cmd/ios-app/lint.sh` clean (SwiftFormat + `swiftlint --strict`), zero compiler warnings, no trailing commas in multiline literals.
- Copy follows `docs/voice-and-terms.md`.
- Keep `PWUsage/Views/Day/README.md`, `PWUsageCore/SolarForecast/README.md` and `docs/plans/2026-11-29-ios-web-solar-forecast-parity.md` accurate in the same change.
- Server migrations come only from `npm run db:migration:create <name>` (never by hand) and must be idempotent.
- Commits: conventional messages, `git -c commit.gpgsign=false commit`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**Commands:** core tests `./cmd/ios-app/run-core-tests.sh --filter <Suite>`; simulator tests
`cd cmd/ios-app && ./run-tests.sh --quick <Suite>`; web `cd cmd/next-app && npm test -- --run <file>`;
Wasm rebuild `cmd/next-app/scripts/build-pwusage-core-wasm.sh`.

## Review Focus

1. **The device crosses local midnight while a batch is cached.** The week card and the weights must re-anchor to the new "today": no stale "tomorrow" bar, and day 4's weight moves with the date (Task 5 and Task 6 tests use `now` after midnight on the batch's fetch day).
2. **The forecast covers only part of the week** (an old 4-day batch, or a short response). The card shows only covered days and Smart Shift falls back to history for uncovered hours, never zero solar (tests in Task 1, Task 5 and Task 6).
3. **A DST change inside the week.** Days of 23 or 25 hours keep correct per-day kWh, and the weight edges land on local midnight (Task 5 and Task 6 tests in America/Chicago across the November fall-back).
4. **Thin or gappy home history** (new install, Tesla gaps). With under 7 complete days the tick is hidden and nothing reads 0 kWh of usual use (Task 7 test).
5. **Upgrading with a cached 4-day batch.** It's refetched once (revision changes), and correction history is kept (the fingerprint is unchanged) (Task 1 test).

---

### Task 1: Keep a week of forecast hours on the phone

**Files:**
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/OpenMeteoClient.swift:111` (`forecast_days` → `"9"`)
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/OpenMeteoWeather.swift:58-110`
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/OpenMeteoProvider.swift:68-72,224-226`
- Test: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/SolarForecast/OpenMeteoWeatherTests.swift`, `OpenMeteoProviderTests.swift` (create either if missing; reuse `SolarProviderFixture`)

**Interfaces:**
- Produces: `OpenMeteoWeather.maximumHourlyRows = 288` (static). `intervals(layout:location:window:siteTimeZone:retainingAdjacentDays:keepingThrough:)` with a new trailing parameter `keepingThrough: Date? = nil`. `OpenMeteoProvider.keptForecastDays = 8` (hours are kept to the start of the 8th local day after `window.start`, which is the end of day +7). Batches carry hours through day +7 when Open-Meteo has them.

- [ ] **Step 1: Write failing tests**
  - `parsesNineForecastDays`: a 264-row response (2 past + 9 forecast UTC days) parses; the old 240 limit made it throw.
  - `keepsHoursThroughKeepingThrough`: window = now…end of tomorrow, `keepingThrough` = start of local day +8. The last interval's `periodEnd` equals `keepingThrough`.
  - `missingHoursAfterWindowDoNotReject`: radiation is `null` after the window end but before `keepingThrough`. No throw, and the intervals stop at the last complete hour.
  - `missingRequiredHourStillRejects`: a `null` inside the window throws `OpenMeteoClientError.invalidResponse` (unchanged behaviour).
  - `cacheRevisionTagsWeekHorizon`: `configuration(...).cacheRevision` ends with `"@week"` and `fingerprint` is unchanged from the value before this change.
- [ ] **Step 2: Run `./cmd/ios-app/run-core-tests.sh --filter OpenMeteo` and confirm the new tests fail.**
- [ ] **Step 3: Implement.** `retentionEnd = max(existing retentionEnd, keepingThrough ?? existing)`. The row guard uses `maximumHourlyRows`. The provider passes `keepingThrough: SiteTimeZone(request.siteTimeZone).startOfDay(addingDays: keptForecastDays, to: request.window.start)` and appends `"@week"` to `cacheRevision` only, never to `fingerprint`, so history identity survives.
- [ ] **Step 4: Run the suite again: PASS. Run `./cmd/ios-app/run-core-tests.sh` (all) and confirm nothing else regressed.**
- [ ] **Step 5: Commit** `feat(ios): keep a week of solar forecast hours`

### Task 2: `laterDays` correction group (shared core)

**Files:**
- Modify: `.../SolarForecast/SolarForecastHistory.swift` (cohort enum, `pastForecast`, `record` trim)
- Modify: `.../SolarForecast/SolarForecastCorrection.swift:119-160` (`SolarForecastCohortCorrection`)
- Modify: `.../SolarForecast/SolarForecastService.swift:121-152`
- Modify: `.../SolarForecast/SolarForecastProvider.swift:234-252` (`SolarForecastCorrectionSummary`)
- Test: `Tests/PWUsageCoreTests/SolarForecast/SolarForecastCorrectionTests.swift`, `SolarForecastHistoryTests.swift`

**Interfaces:**
- Produces: `SolarForecastTrainingCohort.laterDays` (fetched on the site-local date two days before the target's). `SolarForecastCohortCorrection(sameDay:dayAhead:laterDays: = .identity)` with `public let laterDays`. `apply` maps lead ≥ 2 to `laterDays`. `SolarForecastCorrectionSummary` gains `laterDaysFactors: [Int: Double]` and `laterDaysSamples: Int` (defaulted). `SolarForecastHistory.recordedHorizon: TimeInterval = 72 * 3600`.

- [ ] **Step 1: Write failing tests**
  - `laterDaysAppliesFromLeadTwo`: with factors sameDay 0.9, dayAhead 0.8 and laterDays 1.2, intervals at lead 0, 1, 2 and 5 scale by 0.9, 0.8, 1.2 and 1.2.
  - `laterDaysWithoutSamplesStaysRaw`: with `laterDays = .identity` and dayAhead 0.8, a lead-3 interval is unchanged.
  - `pastForecastLaterDaysUsesFetchTwoDaysBefore`: fetches on D−2 and D−1 both cover hour H on D. `.laterDays` returns D−2's value and `.dayAhead` returns D−1's.
  - `recordKeepsOnlyThreeDays`: an entry recorded at `fetchedAt` keeps no hour with `hourStart >= fetchedAt + 72h`.
  - `serviceTrainsThreeCohorts`: `SolarForecastService.corrected` returns a summary with `laterDaysSamples > 0` when history holds D−2 captures paired with actuals.
- [ ] **Step 2: Run `--filter SolarForecast` and confirm the new tests fail.**
- [ ] **Step 3: Implement.** In `pastForecast`, `wantedDay` is target −2 for `.laterDays`, and the `fetchedAt <= hour` rule stays `.sameDay`-only. `record` filters `hours` to `hourStart < fetchedAt + recordedHorizon` before saving. The service already loops `allCases`, so pass `factors[.laterDays] ?? .identity` and fill the summary.
- [ ] **Step 4: Run the suite: PASS. Run all core tests: PASS. The parity test `OpenMeteoParityTests` may now fail on lead-2 hours; leave it for Task 3.**
- [ ] **Step 5: Commit** `feat(solar): correct later forecast days with their own factors`

### Task 3: Web gets `laterDays` (Wasm bridge, history cohort, parity)

**Files:**
- Modify: `cmd/next-app/wasm/PWUsageCoreBridge.swift:452-520` (request `laterDaysPastForecast: [PastForecastHourPayload]`, decoded as `[]` when absent; response `laterDays`)
- Modify: `cmd/next-app/src/lib/solar-forecast-wasm.ts:55-140` (`laterDaysPastForecast: SolarForecastHourEnergy[]` input, `laterDays` output)
- Modify: `cmd/next-app/src/lib/solar-forecast-repo.ts:366-500` (`upsertHistoryCohorts` adds the `later_days` bucket when `hourLocalDay === addDays(fetchLocalDay, 2)`; `readHistoryCohorts` returns `laterDaysPastForecast`)
- Modify: `cmd/next-app/src/lib/solar-forecast-service.ts:370-415` (pass the third cohort; store `correctionSummary.laterDays`)
- Create: migration via `npm run db:migration:create widen_solar_forecast_history_cohorts`. It drops and re-adds the `cohort` CHECK as `IN ('same_day','day_ahead','later_days')`, idempotently (`DROP CONSTRAINT IF EXISTS` on the actual constraint name, read it from `\d "SolarForecastHistory"`)
- Modify: `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/SolarForecast/matched-open-meteo.json` expected values, and `OpenMeteoParityTests.swift`
- Modify: `docs/plans/2026-11-29-ios-web-solar-forecast-parity.md` ("Both use separate same-day, day-ahead and later-days correction")
- Test: `cmd/next-app/src/lib/solar-forecast-postgres.test.ts`, `solar-forecast-service.test.ts`

**Interfaces:**
- Consumes: Task 2's `SolarForecastCohortCorrection(sameDay:dayAhead:laterDays:)`.
- Produces: `readHistoryCohorts(...)` returns `{ sameDayPastForecast, dayAheadPastForecast, laterDaysPastForecast }`. `correctSolarForecastWasm` output gains `laterDays: SolarForecastCorrectionDTO`.

- [ ] **Step 1: Write failing tests**
  - postgres: `upsertHistoryCohorts stores hours two local days ahead as later_days`, and `readHistoryCohorts returns laterDaysPastForecast`.
  - service: `refresh passes laterDaysPastForecast to correction and stores laterDays in the summary`.
  - Swift parity: regenerate expectations so lead-2 hours use the `laterDays` factor (identity when the fixture has no D−2 captures). Assert iOS and web match within `0.00000001` kW, as before.
- [ ] **Step 2: Run `npm test -- --run src/lib/solar-forecast-postgres.test.ts src/lib/solar-forecast-service.test.ts` and confirm FAIL.**
- [ ] **Step 3: Implement, create the migration with the generator, and rebuild Wasm with `cmd/next-app/scripts/build-pwusage-core-wasm.sh`.**
- [ ] **Step 4: Run the web tests: PASS. Run `--filter OpenMeteoParity`: PASS. Run `npm run lint` and `npx tsc --noEmit` in `cmd/next-app`: clean.**
- [ ] **Step 5: Commit** `feat(solar): later-days correction cohort on the web`

### Task 4: App-level check that the published forecast reaches day +7

**Files:**
- Unchanged by design: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator+AutomaticForecast.swift:120-131`, `cmd/ios-app/PWUsage/App/PWUsageAppModel+BackgroundForecast.swift:40-60`. The required window stays at the end of tomorrow, and the provider (Task 1) extends the kept hours.
- [ ] **Step 1: Add `automaticForecastPublishesWeek` to the existing automatic-forecast coordinator suite** (find it with `rg -l "automaticOnly" cmd/ios-app/PWUsageTests`). With a stubbed client returning 9 forecast days, the publication's last `periodEnd` ≥ the start of local day +7.
- [ ] **Step 2: Run `cd cmd/ios-app && ./run-tests.sh --quick <Suite>`: PASS (Task 1 already delivers it).**
- [ ] **Step 3: Commit** `test(ios): automatic forecast publishes a week`

### Task 5: Smart Shift weights days 4–7

**Files:**
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/LoadTiming/LoadTimingForecastEstimator.swift` (constants and assumption text, line ~131)
- Modify: `.../LoadTiming/LoadTimingForecastEstimator+Model.swift:94-225` (`FlowModel`)
- Test: `Tests/PWUsageCoreTests/LoadTiming/LoadTimingForecastWeightingTests.swift` (create)

**Interfaces:**
- Produces: `LoadTimingForecastEstimator.forecastDayWeights: [Double] = [1, 1, 1, 0.75, 0.75, 0.5, 0.5]` (index = site-local calendar days from `clock.start`; index ≥ 7 or past `forecastEnd` means history). `FlowModel.forecastWeight(at date: Date) -> Double` (0 outside the forecast window).

- [ ] **Step 1: Write failing tests** (America/Chicago, `now` = 10:00 local, a flat pattern with home 1 kW and battery 0, typical grid export 2 kW, dull export 0 kW, forecast 5 kW every hour):
  - `dayOneToThreeUseForecastOnly`: `flow(at: day 3 noon).netExportKw == 4`.
  - `dayFourMixesThreeQuarters`: day 4 noon gives `0.75*4 + 0.25*2 == 3.5`.
  - `daySixMixesHalf`: gives `0.5*4 + 0.5*2 == 3`.
  - `cautiousMixUsesDullDay`: cautious day 4 noon gives `0.75*4 + 0.25*(2 + (0-2)/√7)`.
  - `missingHistorySideUsesForecastFully`: with `gridNetExportKw == nil`, day 5 gives `4`.
  - `weightEdgesAtLocalMidnight`: `boundaries` includes the local midnights that start days 4 and 6, including across the 2026-11-01 fall-back.
  - `afterMidnightWeightsReanchor`: with `clock.start` at 00:30 the next day, the former day 4 is now day 3 (weight 1).
  - `assumptionTextDescribesMix`: `assumptions(for: .forecast(...))` contains "then a mix of your forecast and your last four weeks through day 7".
- [ ] **Step 2: Run `--filter LoadTimingForecastWeighting` and confirm FAIL.**
- [ ] **Step 3: Implement.** In `flow(at:)`, when `0 < w < 1` compute both sides (forecast flow as today; history flow with the existing cautious √7 move) and return `w*f + (1−w)*h` for both `netExportKw` and `physicalSurplusKw`. If one side is `nil`, return the other. `hasContext` and `hasForecast` accept either side in weighted hours. Add the day-weight change instants to `boundaries`. Day index comes from `clock.siteTimeZone.calendarDays(from: clock.start, to: date)`.
- [ ] **Step 4: Run the suite: PASS. Run all `LoadTiming` and `SmartShift` core suites: PASS. Update any expectations that changed only because forecast hours now reach day 7, and say so in the commit body.**
- [ ] **Step 5: Commit** `feat(smart-shift): weight forecast days 4–7 toward history`

### Task 6: `WeekSolarOutlook` model

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/DayChart/WeekSolarOutlook.swift`
- Test: `Tests/PWUsageCoreTests/DayChart/WeekSolarOutlookTests.swift`

**Interfaces:**
- Produces:
  ```swift
  public struct WeekSolarOutlook: Equatable, Sendable {
      public struct Day: Equatable, Sendable {
          public let dayStart: Date
          public let solarKwh: Double
          public let isFaded: Bool      // days +4…+7
          public let isComplete: Bool   // forecast covers the whole local day
      }
      public let days: [Day]            // tomorrow…day +7, covered days only, in order
      public let usualDailyUseKwh: Double?
      public var coverageRatio: Double? // Σ solarKwh / (usual × days.count); nil without usual use
      public var overDays: Int          // solarKwh > usual × 1.25
      public var underDays: Int         // solarKwh < usual × 0.5
      public init?(intervals: [SolarForecastInterval], usualDailyUseKwh: Double?, timeZone: TimeZone, now: Date)
  }
  ```
  It returns `nil` when no day from tomorrow on has any forecast production. The thresholds 1.25 and 0.5 are named static constants.

- [ ] **Step 1: Write failing tests:** `sevenDaysFromTomorrow`; `excludesToday`; `fadesDaysFourToSeven`; `partialDayMarkedIncomplete` (coverage ends at local noon on day +5); `dropsUncoveredDays` (a 4-day batch gives 3 days); `dstDaySumsTwentyFiveHours` (America/Chicago 2026-11-01); `coverageRatioAndCounts` (solar [24,31,9,14,27,33,30] with usual 28 gives ratio 168/196, overDays 0 (none > 35), underDays 1 (only 9 < 14)); `nilWithoutProduction`; `afterMidnightReanchors`.
- [ ] **Step 2: Run `--filter WeekSolarOutlook` and confirm FAIL.**
- [ ] **Step 3: Implement.** Clip intervals to each local day with `SiteTimeZone`, and use kWh = Σ powerKw × overlap hours.
- [ ] **Step 4: Run: PASS.**
- [ ] **Step 5: Commit** `feat(ios): week solar outlook model`

### Task 7: Usual daily use from on-device history

**Files:**
- Create: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/DayChart/UsualDailyUse.swift`
- Modify: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator.swift` (`@Published var usualDailyUseKwh: Double?`, reset with the other per-site state at lines ~338 and ~371)
- Create: `cmd/ios-app/PWUsage/State/Home/DashboardCoordinator+UsualUse.swift` (`func refreshUsualDailyUse() async`, called wherever `refreshTodayFlowDay()` runs after a history sync)
- Test: `Tests/PWUsageCoreTests/DayChart/UsualDailyUseTests.swift`

**Interfaces:**
- Produces: `enum UsualDailyUse { static let windowDays = 28; static let minimumDays = 7; static let maximumMissingSlots = 3; static func medianKwh(days: [EnergyFlowDay], now: Date, timeZone: TimeZone) -> Double? }`. It uses complete days strictly before today within the window, where complete means at most 3 `nil` `loadWh` slots, and the total comes from `DayEnergyTotals.sum(day).loadWh / 1000`.

- [ ] **Step 1: Write failing tests:** `medianOfCompleteDays`; `skipsToday`; `skipsDaysWithGaps` (4 missing slots); `nilUnderSevenDays`; `ignoresDaysOutsideWindow`.
- [ ] **Step 2: Run `--filter UsualDailyUse` and confirm FAIL.**
- [ ] **Step 3: Implement the core function. Then the coordinator reads `history.flowDays(scope:from: midnight−28 days, to: midnight)` and publishes the median, with the same generation and cancellation checks as `refreshTodayFlowDay`.**
- [ ] **Step 4: Run core tests: PASS. Build the app (`./run-tests.sh --quick DashboardCoordinator` or the nearest coordinator suite): PASS, no warnings.**
- [ ] **Step 5: Commit** `feat(ios): usual daily use from on-device history`

### Task 8: Future days and midpoint plotting in `DayChartModel`

**Files:**
- Modify: `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/DayChart/DayChartModel.swift`
- Test: `Tests/PWUsageCoreTests/DayChart/DayChartModelTests.swift`

**Interfaces:**
- Produces: `DayChartForecastPoint` times are **interval midpoints** (clipped into the day). A new public `init(futureDayStart: Date, forecast: [SolarForecastInterval], usualUse context: LoadTimingForecastEstimator.PlanningContext?, timeZone: TimeZone)` builds `points == []`, `axisEnd == dayEnd`, `now == nil`, `forecast` over the whole day, and `expectedUse: [DayChartForecastPoint]` (one per pattern slot, at the slot midpoint, `homeKw`). Also `public let expectedTotals: (solarKwh: Double, useKwh: Double?)?`, set only for future days, and `public var isFuture: Bool`. `selection(at:)` reads `forecastKw` by **linear interpolation between neighbouring forecast points**, so it matches the drawn line.

- [ ] **Step 1: Write failing tests:** `forecastPointsAtIntervalMidpoints` (09:00–10:00 plots at 09:30); `selectionInterpolatesForecast` (09:30 = 2 kW, 10:30 = 4 kW, so 10:00 reads 3); `futureDayHasNoReadings`; `futureDayExpectedUseFromPattern`; `futureDayTotals`; `todayUnchangedExceptMidpoint`.
- [ ] **Step 2: Run `--filter DayChartModel` and confirm FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run: PASS. Update other expectations that shifted only by the 30-minute midpoint.**
- [ ] **Step 5: Commit** `feat(ios): future days in the day chart model; plot forecast at hour midpoints`

### Task 9: Home "Next 7 days" card and forward navigation

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Home/WeekSolarCard.swift` (Swift Charts `BarMark` per day, solar colour, opacity 0.55 when `isFaded`, a `RuleMark` tick at `usualDailyUseKwh` spanning each bar, weekday labels, summary line and legend). Each bar is a `NavigationLink` to `DayEnergyView(coordinator:date:)`.
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardView.swift` (a section under Today, shown when `WeekSolarOutlook(...)` is non-nil)
- Modify: `cmd/ios-app/PWUsage/Views/Day/DayEnergyView.swift` (`date: Date?` where nil means today. The next arrow is visible and enabled while `date < today + 7`, and the previous arrow steps back toward today but stays hidden on today. A future date renders `DayChartModel(futureDayStart:...)`, and the totals tiles show "Expected solar" and "Usual use". The title is the weekday.)
- Modify: `cmd/ios-app/PWUsage/Views/Day/DayEnergyChart.swift` (draw `expectedUse` as a dashed line in the load colour)
- Modify: `cmd/ios-app/PWUsage/Views/Day/DayEnergyPresentation.swift` (VoiceOver for future days)
- Create or modify: summary-line presentation in `DashboardPresentation.swift` (`static func weekSolarSummary(_ outlook: WeekSolarOutlook) -> String`). Copy per the voice guide, for example "Solar should cover about 86% of your usual use", or "Up to 33 kWh of solar a day this week" without usual use.
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardPreviewFixtures.swift` and the demo data path (`DemoAPI`), so demo and previews have a 7-day forecast and history
- Modify: `cmd/ios-app/PWUsage/Views/Day/README.md`, `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/README.md`
- Modify: `TODO.md` (add: "EV planner forecast lookup misses :30 slots (`charge-planner.ts:211`)")
- Test: `cmd/ios-app/PWUsageTests/WeekSolarPresentationTests.swift` (create)

**Interfaces:**
- Consumes: `WeekSolarOutlook` (Task 6), `coordinator.usualDailyUseKwh` (Task 7), `DayChartModel(futureDayStart:...)` and `expectedUse` (Task 8), `coordinator.householdPattern`.

- [ ] **Step 1: Write failing tests:** `summaryWithUsualUse` and `summaryWithoutUsualUse` (exact strings); `voiceOverDayLabel` ("Tuesday, about 9 kWh of solar, under your usual 28"); `nextArrowStopsAtDaySeven`.
- [ ] **Step 2: Run `cd cmd/ios-app && ./run-tests.sh --quick WeekSolarPresentationTests` and confirm FAIL.**
- [ ] **Step 3: Implement the views and presentation.**
- [ ] **Step 4: Run the tests: PASS. Run `./cmd/ios-app/lint.sh`: clean. Run the full `./run-tests.sh` once: PASS, zero warnings.**
- [ ] **Step 5: Device check handoff.** Give the worktree path and `open /Users/kevm/github/pwusage/.worktrees/week-ahead-solar/cmd/ios-app/PWUsage.xcodeproj` for an on-device look at the card, the forward arrows and Smart Shift's assumption text.
- [ ] **Step 6: Commit** `feat(ios): Next 7 days solar card and future days on the day screen`
