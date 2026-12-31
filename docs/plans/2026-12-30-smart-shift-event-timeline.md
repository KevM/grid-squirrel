# Smart Shift Event Timeline Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Give the driver a three-day view of charging and driving, a week map and a reversible way to try different home charging times.

**Architecture:** Keep the ten-day optimizer authoritative. Add a member-scoped, read-only timeline response alongside the existing forecast. PWUsageCore validates and groups events, while the iOS page owns selection, navigation, transient previews and device-local charge choices.

**Tech Stack:** TypeScript, Next.js App Router, Vitest, Swift, SwiftUI, MapKit, PWUsageCore and Swift Testing.

---

[Design and acceptance cases](2026-12-30-smart-shift-event-timeline-design.md) · [Issue #806](https://github.com/gridsquirrel/grid-squirrel/issues/806)

## Delivery order

| Slice | Tasks | Exit condition |
| --- | --- | --- |
| 1. Projection | 1–4 | A member can fetch a reconciled baseline. Existing forecast consumers are unchanged. |
| 2. Read-only timeline | 5–7 | A developer can try the busy three days on iPhone and iPad, including day folds and trip edits. |
| 3. Map | 8 | Week navigation round-trips through a selected trip without losing state. |
| 4. Simulation | 9–12 | Move, skip, undo and reset operate on repriced alternatives. Only completed actions persist and update local reminders. |
| 5. Release | 13–14 | Privacy, fallback, accessibility, observability and regression checks pass. |

Start the observability and disable-switch tests in task 13 alongside task 4. The baseline can ship internally before simulation. Hide unavailable actions. Task 9 can start after task 4. Keep each wire change and its Swift decoder in the same change. Production enablement follows the release checks. The UI switches in the prototypes are experiments. Ship single selection and real forecast inputs. Leave live charging, charge commands, public rate optimization, server-side overrides and a new charger directory out of this work.

## Working conventions

Read [the web guide](../../cmd/next-app/AGENTS.md), [the iOS guide](../../cmd/ios-app/AGENTS.md), the touched folders’ parent READMEs, [EV calendar responsibilities](../../cmd/next-app/src/lib/ev-calendar/README.md) and [copy rules](../voice-and-terms.md). Use the repo Swift testing and SwiftUI patterns skills for the respective implementation tasks. Keep generated Xcode files out of commits.

Paths below use these prefixes from the repo root. A plus marks a proposed file.

| Prefix | Directory |
| --- | --- |
| W | `cmd/next-app/src/lib/ev-calendar` |
| R | `cmd/next-app/src/app/api/site/[id]/ev-calendar` |
| C | `cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar` |
| K | `cmd/ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/EvCalendar` |
| A | `cmd/ios-app/PWUsage` |
| L | `cmd/ios-app/PWUsage/Views/LoadTiming` |
| T | `cmd/ios-app/PWUsageTests` |

For each task, add the named regression first. Run the indicated command before and after the change. Confirm the first failure identifies the missing behavior, then require passing assertions and a nonzero test count. Stage the listed files and relevant README changes only. Check `git diff --cached --check` and commit with the task’s message. Use these commands from the repo root, substituting each named suite.

```sh
(cd cmd/next-app && npm test -- --run src/lib/ev-calendar)
(cd cmd/next-app && npm test -- --run 'src/app/api/site/[id]/ev-calendar/routes.test.ts')
./cmd/ios-app/run-core-tests.sh --filter EvTimelineTests
./cmd/ios-app/run-tests.sh --quick SmartShiftTimelineTests
```

## Slice 1 · Projection

### 1. Lock down planner behavior

Files — `W/charge-planner.test.ts`, `W/charge-planner.ts`, `W/trip-chainer.test.ts`.

- [ ] Add a fixture for a home with off-peak pricing from 8 PM to 8 AM. Assert a 7:30 PM return starts charging at 8 PM, an 8:30 PM return starts at 8:30 PM and a genuinely cheaper later window still wins. Include a non-half-hour tariff boundary and a short gap before departure.
- [ ] Run the web library tests. The first two examples should already pass. Inspect `findBestWindow` before changing it. It sorts starts and preserves the earliest price within half a cent. Add eligible tariff boundaries to its candidate set only if the regression shows a missed window. Preserve the latest fully priced baseline for savings.
- [ ] Cover two stops chained across a gap, an overnight absence and a confirmed reading midway through a trip. Assert zero eligible home minutes between chained stops and no second deduction of the outbound leg.
- [ ] Commit `test(ev): pin home windows and driving demand for the timeline`. Separate any pricing fix with its reproducer.

### 2. Extract a reusable planning pass

Files — `W/ev-calendar-forecast-service.ts`, `W/ev-calendar-forecast-service.test.ts`, `W/charge-planner.ts`, +`W/timeline-inputs.ts`, +`W/timeline-inputs.test.ts`.

- [ ] Snapshot plan DTOs and bill totals for two vehicles competing for one export cushion. Include missing tariffs, a stop-required plan and three sessions. Compare the old entry point with the extracted pass on identical inputs.
- [ ] Extract the vehicle loop from `getEvCalendarForecastForSite`. Pass one clock, ordered cars, scoped subscriptions, trips, confirmed anchors, unavailability, time zone, billing boundary, tariff, household pattern and solar intervals. Initialize a **fresh** shared bank per complete pass. Preserve vehicle order and the existing `forForecastClients` mapping.
- [ ] Give timeline requests read-only input loading. Audit nested billing, solar, job and pattern readers for writes. Use existing snapshots or pure reads. Missing inputs yield an unavailable result. Do not call the normal forecast service with only `syncIfStale: false`. It can still seed jobs, prune trips and schedule work.
- [ ] Add throwing spies for seed, prune, sync, snapshot writes and background work. Verify repeat calls produce identical results and leave input maps untouched. Run web library tests. Commit `refactor(ev): share a deterministic household planning pass`.

### 3. Produce ordered battery events

Files — `W/charge-planner.ts`, `W/trip-chainer.ts`, +`W/timeline-projection.ts`, +`W/timeline-projection.test.ts`, `W/trip-privacy.test.ts`.

- [ ] Encode the design’s busy fixture in battery percentage points. Assert both intermediate levels and conservation of energy. Use synthetic fixture values only in tests.

```text
start 68
Tue   -4 -6 -5 -5       => 48    charge +32 => 80
Wed   -18 -6 -3 -6 -5   => 42    charge +38 => 80
Thu   -7 -7 -3 -6       => 57
Fri   -35                => 22
skip Tue, before Wednesday night          => 10
```

- [ ] Carry member-visible trip identity through both full-day and split-block consumption events in `buildDailyDemands`. Use the planner’s effective battery kWh and adjusted departure/return times. Retain the chain’s actual per-leg allocations. If the route only supports a group total, mark intermediate levels unknown and show the supported group result.
- [ ] Merge driving, unattributed usage and session boundaries in chronological order. Resolve a return before a charge starting at the same instant. Compute in unrounded battery kWh. Convert wall energy once using charging efficiency. Split elapsed charge at local midnight for day totals while keeping one session identity. Use one allowance for usual driving. Keep other members’ contribution anonymous.
- [ ] Reconcile consumption to planner totals using their local departure-day convention. Separately test actual battery at midnight for overnight legs. Stop estimates after depletion or a required unknown top-up. Emit the last reliable point and first shortfall. If reconciliation fails, fall back rather than invent a trip effect.
- [ ] Run web library tests including two shared members, DST, an in-progress trip and an unknown return. Commit `feat(ev): project battery levels at trip and charging boundaries`.

### 4. Add a private, versioned timeline contract

Files — +`R/timeline/route.ts`, `R/routes.test.ts`, +`W/timeline-service.ts`, +`W/timeline-service.test.ts`, +`C/EvTimeline.swift`, +`K/EvTimelineTests.swift`, `C/README.md`, `W/README.md`.

- [ ] Pin one JSON example in route and Swift decoding tests. Proposed request to `POST /api/site/[id]/ev-calendar/timeline` for the baseline is `{"vehicleJobId":"car-a","edits":[]}`. Keep the new response separate from the headless forecast used by notifications and Bill Outlook.
- [ ] Define v1 with this minimum shape. Use the existing session DTO for complete charge details. Keep seconds and percentages explicit. Use nullable results for unknown battery levels.

```ts
type Point = {
  key: string
  kind: 'trip' | 'charge' | 'other'
  tripId?: number
  sessionKey?: string
  startAt: string
  endAt: string | null
  beforePct: number | null
  afterPct: number | null
  endpoint: 'stop' | 'home' | 'unknown'
  quality: 'estimated' | 'partial' | 'unknown'
}
type TimelineV1 = {
  version: 1
  vehicleJobId: string
  revision: string
  asOf: string
  validUntil: string
  timeZone: string
  points: Point[]
  sessions: { key: string, charge: PlannedChargeSessionDTO }[]
  firstShortfallAt: string | null
  coverageEnd: string
  reasonTripId?: number
}
```

- [ ] Follow `R/forecast/route.ts` for request tracing, current user, site access and private no-store responses. Validate the job belongs to the authorized site. Scope visible trip IDs to the requesting member. Use a stable key within the revision for each logical session, independent of its simulated time. Reuse viewer trip keys for view selection. Never send private source IDs for other members or map data in this response.
- [ ] Build the opaque revision from normalized effective inputs including viewer scope, driving settings, trip versions, other demand, rates, credits, solar, home location version and battery anchor. Bind the server-issued evaluation instant to the revision. Reuse it for previews and expire at the next relevant boundary. Recheck actual time and authorization for every request. Reject incompatible revisions. Do not vary the revision just because milliseconds passed.
- [ ] Verify malformed requests, cross-site cars, two viewers, unknown version, missing fields and an older server returning 404. Assert legacy forecast and saved snapshot shapes stay unchanged. Run library, route and core tests. Commit `feat(ev): serve and decode a member-scoped timeline`.

## Slice 2 · Read-only timeline

### 5. Group events and own the request lifetime

Files — +`C/EvTimelineDays.swift`, `K/EvTimelineTests.swift`, `A/Networking/PWUsageAPI+EvCalendar.swift`, `A/Demo/DemoAPI+EvCalendar.swift`, +`A/State/EvCalendar/EvTimelineModel.swift`, `T/PWUsageAPITests+EvCalendar.swift`, +`T/EvTimelineModelTests.swift`.

- [ ] Test today plus two local calendar dates across both clock changes. Place one cross-midnight session on its start day, carry its remaining energy into the next day and retain the daily minimum when folding. Populate reasonTripId only when the planner can trace a visible session deadline to a later, member-visible trip. Omit it for aggregate or ambiguous demand. Show a later trip only when the planner supplies that evidence.
- [ ] Add a narrow timeline transport beside `EvCalendarAPI` for production, demo and stub responses. Join visible events to existing trip data. Check the current account, site, vehicle, request generation and expiry before applying a result. Reject mismatched or stale trip joins. Avoid fetching per row.
- [ ] Before swapping the daily view out, match the baseline against the displayed car’s anchor, status and session times. On mismatch, refresh the ordinary forecast once and keep the fallback until they agree. Test a slow response arriving after a car switch, membership loss, manual correction, home move and a newer response. On failure keep current daily guidance. Never save this state in `A/State/EvCalendar/EvPlanStore.swift` or feed it to the notification scheduler.
- [ ] Run core `EvTimelineTests` and simulator `EvTimelineModelTests`, `EvPlanStoreTests` and `PWUsageAPITests`. Commit `feat(ios): load and group the current car timeline`.

### 6. Render the gauge and daily cards

Files — `L/LoadTimingView.swift`, `L/LoadTimingView+Page.swift`, `L/LoadTimingView+Presentation.swift`, `L/SmartShiftAnswer+Plan.swift`, +`L/Page/SmartShiftTimeline.swift`, +`L/Page/SmartShiftGauge.swift`, +`L/Page/SmartShiftTimelineState.swift`, `L/Page/SmartShiftPagePreviews.swift`, +`T/SmartShiftTimelineTests.swift`, `T/SmartShiftAnswerTests.swift`.

- [ ] Write tests for fallback, one expanded event, day folding and changing jobs. Verify the car’s current reading, edit sheet, expiry task, loading state and non-car jobs survive the change.
- [ ] Mount the validated timeline in the shared page. Suppress the legacy daily chart and map-led list only while the matching timeline renders. Preserve the details entry, battery correction and All Trips. Check both narrow and wide branches including the loading layout.
- [ ] Use measured header centers in a common coordinate space. Compute marker x as `leading + usableWidth * clampedPct / 100`. Draw the soft fill to that boundary and neutral track beyond it. Extend a level through expanded content. Break at unknown levels. Label changes as percentage points for VoiceOver. Test a 20% minimum with 19%, 20%, 25% and 26% and ensure low markers survive folding.
- [ ] Render a plug-in cue separately from the proposed interval. Use the actual return and tariff when known. Never promise scheduling. Keep the minimum in one decision or warning. Test covered, no calendar, no vehicle reading and required-stop states. Run simulator `SmartShiftTimelineTests`, `SmartShiftPageTests` and `SmartShiftAnswerTests`. Commit `feat(ios): show a three-day battery timeline for planned cars`.

### 7. Preserve trip management

Files — +`L/Page/SmartShiftTripCard.swift`, `L/EvTripSwipeRow.swift`, `L/Trips/EvTripsModel.swift`, `L/Trips/EvTripsScreen.swift`, `T/EvTripsModelTests.swift`, `T/SmartShiftTimelineTests.swift`.

- [ ] Verify exclusion of one occurrence versus ignoring a place, restoration, Combine and Separate eligibility, and retries after a failed mutation. Ensure a removed event safely clears selection.
- [ ] Share the existing editor queue and actions. Keep the confirmation and accessible menu. If the timeline is inside a scroll view that lacks native swipe actions, implement and test the row gesture without stealing vertical scrolling or the charge handle. Preserve undo using existing inverse operations and refresh after uncertain outcomes.
- [ ] Draw chain connectors. Track destination weather separately in [#903](https://github.com/gridsquirrel/grid-squirrel/issues/903). Keep distance inside the transient MapKit presentation and maintain clearance for Apple’s logo and legal link. Preserve missing-location messaging and anonymous household demand. Test a real trip edit invalidating a preview.
- [ ] Run simulator `EvTripsModelTests` and `SmartShiftTimelineTests`. Commit `feat(ios): preserve trip controls and chained stops in Smart Shift`.

## Slice 3 · Geography

### 8. Synchronize the seven-day map

Files — `L/Page/SmartShiftTripMap.swift`, `L/Page/SmartShiftTripMapState.swift`, `L/Page/SmartShiftTripSelection.swift`, `L/Page/SmartShiftTripPins.swift`, +`L/Page/SmartShiftWeekMap.swift`, `L/LoadTimingView+Sheets.swift`, `L/Trips/EvTripsScreen.swift`, `T/SmartShiftTripPinsTests.swift`, `T/SmartShiftTripSelectionTests.swift`, `T/SmartShiftTripMapStateTests.swift`.

- [ ] Test repeated visits, numbered calendar-colored pins, an unlocated stop, filtering away the selected event and manual camera preservation. Replace any reconciliation limited to the next three trips with keys from the correct selection scope.
- [ ] Use the existing transient stop loader and route helpers. Fit the week from the header. Open the chosen destination from the embedded map itself. Synchronize pin and carousel with one selection. A filter change must not cause an endless camera or scroll feedback loop.
- [ ] On return unfold and scroll to the chosen header. Outside three days, open the corresponding All Trips item. Retain page-owned simulation through both transitions. Clear map data on scope changes. Check compact and split layouts.
- [ ] For a required public stop, surface the warning before departure. Use existing approved data for compatible options only if available. Otherwise offer a Maps search or directions without claims about availability or compatibility. Keep estimates unknown beyond an unplanned top-up.
- [ ] Run the three named map suites and `EvTripRoutesTests`. Commit `feat(ios): connect timeline selection to the week map`.

## Slice 4 · Simulation

### 9. Constrain and reprice the existing optimizer

Files — `W/charge-planner.ts`, `W/charge-planner.test.ts`, +`W/timeline-alternatives.ts`, +`W/timeline-alternatives.test.ts`, `W/timeline-service.ts`.

- [ ] Specify a skipped logical session, a moved session, an unavailable chained gap and a partial window. With no edits assert exact baseline equality. With edits verify departure feasibility, subsequent windows, target headroom and changed cost. Preserve the baseline result and its initial banks. A skip comparison changes only the focused session constraint. If repricing moves a subsequent session, identify the changed session alongside the comparison.
- [ ] Build eligible home windows from the complement of merged absences, intersected with actual time, deadlines and priced intervals. Reuse `scoreWindow`, `findBestWindow`, charger power and existing split and recovery rules. Generate an opaque ID per allowed gap. Give ineligible gaps a safe reason. Never treat a calendar event end as proof of arrival home.
- [ ] Constrain a move to its chosen gap. Suppress a skipped opportunity through its original window so replanning cannot quietly add it back. Keep earlier decisions fixed and recompute subsequent sessions from the changed state. If a later edit no longer applies, return a conflict with the affected session. Do not drop it silently.
- [ ] Compare complete household passes with fresh banks. Cover cloudy days with prior exports, depleted credits, cycle rollover, a tariff change, two cars, and a later required stop. Compare equivalent delivered energy for savings and label a lower-energy option as partial. Run web library tests. Commit `feat(ev): reprice constrained home charging alternatives`.

### 10. Expose bounded preview requests

Files — `R/timeline/route.ts`, `R/routes.test.ts`, `W/timeline-service.ts`, `W/timeline-service.test.ts`, `C/EvTimeline.swift`, `K/EvTimelineTests.swift`, `A/Networking/PWUsageAPI+EvCalendar.swift`, `T/PWUsageAPITests+EvCalendar.swift`.

- [ ] Extend v1 additively. Request alternatives for the focused session only. An example request after moving one charge is below. The server derives timing and prices from validated keys.

```json
{
  "vehicleJobId": "car-a",
  "revision": "example-revision",
  "sessionKey": "charge-b",
  "edits": [{"kind": "move", "sessionKey": "charge-a", "gapKey": "home-2"}]
}
```

- [ ] A skip contains only kind and session key. Keep the immutable baseline keys across edits. An option that requires an expired or missing key returns a conflict. Return the selected projection and alternatives with gap key, eligibility, reason, cost, delivered energy and resulting timeline points. Bound the body, edits and candidate count by the visible opportunities. Reject duplicate edits, fabricated IDs and invalid scopes. Return 409 on stale input and 400 on malformed input. Never trust times, prices or availability from the client.
- [ ] Test independent simultaneous previews, out-of-order responses, an old client ignoring added fields and a malformed optional alternative falling back to the baseline. Assert no production side effects. Run web library and route tests, core `EvTimelineTests` and simulator `PWUsageAPITests`. Commit `feat(ev): exchange versioned charge previews with iOS`.

### 11. Implement reversible simulation state

Files — +`C/EvChargeSimulation.swift`, +`K/EvChargeSimulationTests.swift`, `A/State/EvCalendar/EvTimelineModel.swift`, `T/EvTimelineModelTests.swift`, `L/LoadTimingView.swift`.

- [ ] Test this sequence as a pure state transition. Baseline → move A → skip A → move B → undo A restores the moved A and retains B if feasible. Reset restores the latest baseline. Undo a moved session by restoring its prior constraint, not its original timestamp.
- [ ] Separate baseline, chosen scenario, pending edits and transient drag candidate. Keep one request generation per input revision and edit set. Cancel abandoned work. On conflict refresh once and explain what changed. Never apply a late preview to a different vehicle or silently revert real trip edits.
- [ ] Keep completed choices across navigation and relaunch, scoped to the account, home and car. Revalidate on a new baseline. Clear transient drag state on exit. Test expiry while dragging, an offline request, forecast refresh and edits to shared demand. Assert hovering has no side effects. Completed changes update local reminders and leave real jobs and vehicle controls alone.
- [ ] Run core `EvChargeSimulationTests` and simulator `EvTimelineModelTests`. Commit `feat(ios): keep reversible charging scenarios in memory`.

### 12. Connect charge details, dragging and skip

Files — +`L/Page/SmartShiftChargeCard.swift`, +`L/Page/SmartShiftChargeMove.swift`, `L/Page/SmartShiftTimeline.swift`, `L/Page/SmartShiftTimelineState.swift`, `L/SmartShiftDetailsView+Plan.swift`, `T/SmartShiftTimelineTests.swift`.

- [ ] Test one shared expansion across trips and charges. Show the gain, cost, duration, energy, reason and a comparison through the next affected trips. Use a clear daylight cue and the existing three-day timeline palette. Report the server’s combined export cushion and grid amounts. Avoid fabricating a split between new solar and past exports.
- [ ] Preload alternatives on selection or handle focus. Snapshot home-gap bounds before dragging and freeze them through reordering. Hit-test in scroll coordinates, including edge scrolling. Preview cached outcomes locally. Cancel on invalid drop, interrupted gesture or revision change. Tap and VoiceOver actions use the same eligible options. Never issue a request for each pointer movement.
- [ ] Render a skipped session as a compact Undo row at the old gap. Remove its gain and marker. Update the hero, later trips and gauge from one scenario. Preserve a flat level through the gap absent other consumption. Offer the best feasible later slot first. Apply completed changes immediately, identify the override in the hero and offer Restore recommendation. Keep the daily fallback when alternatives are missing.
- [ ] Test drag versus map tap, swipe, day folding and scrolling on a device. Run simulator `SmartShiftTimelineTests` and `EvTimelineModelTests`. Commit `feat(ios): preview moves and skips from the charge card`.

## Slice 5 · Release

See the [release evidence and remaining rollout checks](../operations/smart-shift-timeline-release.md) for current status.

### 13. Observability and fallback

Files — `R/timeline/route.ts`, `R/routes.test.ts`, `W/timeline-service.ts`, `W/timeline-service.test.ts`, `A/State/EvCalendar/EvTimelineModel.swift`, `T/EvTimelineModelTests.swift`, `docs/operations/observability.md`.

- [x] Land basic outcome logging with task 4 and extend it with task 10. Wrap the route in `observeRoute`. Test one terminal `logEvent` per request. Use `ev.timeline.completed` for success, `ev.timeline.unavailable` for insufficient inputs or disabled capability, `ev.timeline.rejected` for access, validation or revision conflicts and `ev.timeline.failed` for unexpected failures.
- [x] Allowlist mode, outcome reason, version, duration and counts of points and options. Test against canary titles, IDs, coordinates, addresses and request bodies. None may appear in custom fields or thrown error text. Do not add raw revisions or calendar data to logs.
- [ ] Document an Axiom monitor for failed requests and sustained increases in unavailable or stale outcomes. Check existing monitor capacity before adding one. Establish thresholds from internal traffic, record the query and verify it with a known failure in preview. Triage by version and reason, then inspect request traces, freshness of billing and solar data and the most recent deployment.
- [x] Provide one server capability switch to disable timeline responses without changing existing forecasts. Test disabled, older-server and transient-error behavior. Restore the daily UI and preserve real user edits. Avoid refresh loops. Run route, library and `EvTimelineModelTests` checks. Commit `feat(ev): observe timeline outcomes and support rollback`.

### 14. Prove the release candidate

Files — `A/Demo/DemoAPI+EvCalendar.swift`, `L/Page/SmartShiftPagePreviews.swift`, `T/SmartShiftPageTests.swift`, `W/README.md`, `C/README.md`, `cmd/ios-app/README.md`.

- [ ] Ship deterministic demo fixtures for busy days, no charge needed, shared demand, a chained absence, a required charging stop and stale data. Run the five [design walkthroughs](2026-12-30-smart-shift-event-timeline-design.md#acceptance-walkthrough). Record results and screenshots for phone and iPad, both appearances, accessibility text sizes, VoiceOver and reduced motion. Measure marker alignment after folding and after rotating with a card open.
- [ ] Verify an older iOS build against the new server and the new client against a server without the route. Compare bill summary, notification decisions and other jobs before and after previewing. Inspect persisted snapshots for accidental map or simulation content. Verify rollback with an active preview.
- [x] Run the following from the repo root with the documented development database. Require passing builds, lint and nonempty test suites. Record skipped environment-dependent cases separately. Exercise the database-backed shared-member tests against a disposable test database before enabling the feature.

```sh
(cd cmd/next-app && npm run lint && npm run typecheck && npm test -- --run && npm run build)
./cmd/ios-app/lint.sh
./cmd/ios-app/run-core-tests.sh
./cmd/ios-app/run-tests.sh
(cd cmd/ios-app && ./generate.sh && xcodebuild -project PWUsage.xcodeproj -scheme PWUsageDevOptimized -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build)
```

- [ ] Update ownership and recovery documentation. Commit `test(smart-shift): cover the timeline release scenarios`. Roll out to demo and internal devices first. Check latency, fallbacks and stale previews before wider enablement. Keep #806 open until the implementation and acceptance evidence are in place.
