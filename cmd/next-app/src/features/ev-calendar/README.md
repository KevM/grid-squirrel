# Calendar-driven EV trips (`src/features/ev-calendar`)

Cached forecasts check for finished rows (including suspended feeds), legacy identifiers and baseline battery drift in one read. Idle reads skip calendar locks. If work is due, pruning rechecks under lock. Scheduled retention always locks before resolving cars.

For slow forecasts on the site page, inspect [EV stage timings](../../../../../docs/operations/observability.md#ev-forecast-timings).

Server side of the calendar EV charging forecast (Phases 1–3: ingestion, SoC estimation & pruning, rolling charge planner, MapKit JS presentation helpers, and API routes). Design:
[`docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md`](../../../../../docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md).

The [emergency calendar switch](../../../../../docs/operations/incident-response.md#emergency-controls) returns `paused` before new syncs, including forced refreshes. Transient map requests return no stops while paused. [Transient map stops](server/transient-map-stops.ts) use the requesting member’s feeds, filter by date before geocoding and recheck current trips before returning coordinates. Coordinates live only during the request.

[Calendar reads](server/calendar-reads.ts) own trip visibility and return times. [Member edits](server/calendar-edits.ts) resolve the owner’s trip before locking and use its stable identity after a sync. [Shared car edits](server/car-forecast-invalidation.ts) invalidate every feed and recalculate all cars in a single update.

Routed trips and maps are independent of charge plans. Missing driving efficiency uses the crossover estimate (3.3 mi/kWh) for calculations only, including saved routes and baseline miles. The job stays unset until the owner supplies a value. Shared car changes reject in-flight plans. Active trips keep their saved distances and return times.
Energy is recalculated from distance using the current or estimated efficiency, preserving the estimated
return share. A trip edit saves exclusion and chaining together under the site lock. Omitting the override preserves it. Sending null restores automatic chaining. Restoring an excluded trip requires a fresh route. Only the editor’s feeds refresh immediately. Other owners replan on their next sync, even if their calendar provider has no new events.

Suspending a home membership pauses that member’s feeds and excludes their trips from shared
planning, return times and energy deductions. With the [Home readers](../../../README.md#unmapped-home-reads) enabled, the feed owner also needs current Home access. The subscription remains in place. Ended trips
still expire on schedule. Restoring access makes unexpired trips available again.

The planner includes an opaque `availabilityRevision` on vehicle plans with charging windows.
It tracks changes in driving energy due to temperature, absences, known returns, charger settings, the timeline flag and the immutable tariff
versions in effect over the planning horizon. Live export balances and changes of time-of-use
period within one schedule leave it unchanged. A reminder can therefore
fall back to the forecast when a moved time needs rechecking, without sharing event details.

## Feature boundaries

- [Forecast contracts](contracts/forecast.ts) contain vehicle plans and daily totals. Bill and Smart Shift consume these without importing the sync service. [Trip data](contracts/calendar.ts) and [transient map stops](contracts/map.ts) stay separate. The full subscription URL belongs only to the server's sync record.
- [Server code](server) fetches and parses feeds, manages storage and performs sync. [Forecast orchestration](server/ev-calendar-forecast-service.ts) selects the viewer’s data and prepares the response.
- [Planning](planning) uses household demand to schedule charging. Its server inputs include billing, solar forecasts and vehicle state. Keep the viewer’s calendar labels separate from private demands.
- [Domain rules](domain), [presentation](presentation) and [components](components) cover charge detection, units, forecast formatting, settings, maps and the Smart Shift forecast card.

[Calendar settings](components/EvCalendarSettings.tsx) resets drafts when the home changes. [Subscription fields](components/SubscriptionFields.tsx) shares name, mileage and tag controls across creation and editing. The private URL belongs only to the add form.

[The forecast card](components/EvCalendarForecastCard.tsx) owns charge confirmation and coordinates pending actions. [Upcoming trips](components/UpcomingTrips.tsx) owns the selected day and transient map state for one site and car. Cancel reads when that selection changes and keep the list available if map loading fails. The [forecast client](components/forecast-client.ts) shares forced refreshes with calendar settings.

[Finished drives](domain/finished-drives.ts) groups trips by vehicle and applies driving deductions from the latest battery reading. Routing, sync and deductions use the same [trip identity](domain/trip-key.ts) so a shared event stays distinct for each car.

[Charge anchors](server/charge-anchors.ts) save a confirmed reading and clear superseded drift in one transaction. Detected confirmations and dismissals share the site charge lock. [Vehicle snapshot storage](server/vehicle-snapshots.ts) selects the latest reading per car. The forecast reads current snapshots, confirmed anchors and the optional charge dismissal in one database round trip. Charge detection ignores drift. Finished drives also ignore detected charges when checking for mid-trip corrections.

[Calendar transactions](server/calendar-transaction.ts) lock feeds in ID order. Replacement locks active feeds and rolls back stale forecasts. Edits and retention lock all feeds, including suspended ones.

[Vehicle charge](domain/vehicle-soc.ts) calculates baseline driving from elapsed time for current charge, detection and completed drives. Each consumer applies its own rounding and reporting threshold.

[Calendar cars](domain/calendar-cars.ts) adapts Smart Shift jobs for routing and finished trips. Choose the fallback for missing creation dates explicitly when adding a caller.

[Forecast orchestration](server/ev-calendar-forecast-service.ts) starts the 48-hour meter history read before calendar reconciliation when charge detection is enabled and the home has a configured car. Battery readings still wait for sync or pruning. The energyMs and vehicleMs timers can overlap. Charge prompts can still appear without calendar feeds.

Forecasts read household feed presence and viewer-owned subscriptions in one query. Headless reads receive only the presence flag. Blocking sync repeats the query before showing any feedback.

[Calendar refresh](domain/calendar-refresh.ts) selects cached, background or blocking reads for visible feeds. Sync uses the same site-local date rule to decide when fetch validators are safe.

[Calendar feedback](presentation/calendar-feedback.ts) formats advice from visible trips and diagnostics. After a refresh, filter sync results against the viewer’s current feeds before passing them to presentation.

[Forecast charges](domain/forecast-charges.ts) orders planner sessions for the timeline and bill. Calculate totals before moving stop-dependent sessions into fields understood by newer clients.

[Charge summaries](presentation/forecast-presentation.ts) supplies Smart Shift and Estimated Bill with first and later sessions and a separate stop warning only when needed. Use one formatter per forecast.

## Charge planning

[planVehicleCharges](planning/charge-planner.ts) coordinates the first deadline, compares full and split charges, and carries the selected sessions forward. [Charge plan results](planning/charge-plan-result.ts) own session ordering on the wire, empty replay fields and avoided-charge labels. For changes to a specific decision, start with these modules.

| Decision | Owner |
| --- | --- |
| Which trips affect the battery and which dates can the viewer see? | [Driving demand](planning/driving-demand.ts) builds separate planning blocks and visible daily totals. [Trip timing](planning/trip-timing.ts) defines away intervals, shared departure visibility and the gaps that permit charging. Demand assigns baseline consumption to the final block once. |
| When is the car at home with a known price? | [Availability](planning/availability.ts) combines absences with tariff gaps. The reminder revision uses stable inputs even while an absence is in progress. |
| How much export credit is available? | [Export banks](planning/export-banks.ts) projects each rate period using the solar and household inputs. The [interval sweep](planning/interval-sweep.ts) skips expired rows while keeping the first matching forecast in input order. |
| When is the first charge needed? | [First charge requirements](planning/first-charge.ts) calculates the reserve deficit, target and recovery deadline before pricing. |
| How much charging fits? | [Charge sizing](planning/charge-sizing.ts) retries with minimum headroom. The first session requires a full increase after driving. Recovery can accept a partial increase. |
| Is a second plug-in worth it? | [Split charge comparison](planning/split-charge.ts) walks daily reserve needs once and compares equal amounts of energy against the full charge. |
| Which session is cheapest? | [Charge windows](planning/charge-windows.ts) visits rates in start-time order and prices each candidate against its own copy of the banks. Only the chosen plan updates the shared balance. The planner and edited sessions share [home windows](planning/home-windows.ts) over ordered absences. |
| What if the next drive needs more charging? | [Later charges](planning/later-charges.ts) allocates home windows backwards from departure and checks earlier reserves before replacing a schedule. |
| What happens after skipping or moving a charge? | [Scenario replay](planning/replay-scenario.ts) keeps fixed sessions and rechecks later windows using unrounded battery gains. |

Run `npm test -- --run src/features/ev-calendar/planning` for scheduling, timeline and boundary tests.

[Edit refresh](server/calendar-edit-refresh.ts) waits for member-scoped routing when needed. Trip and ignored-location responses use the cached forecast after that attempt, including when the provider is unavailable.

## Pipeline

`calendar-sync-service.ts` syncs the connecting member’s calendars together (`syncSiteCalendars`), with
injected dependencies. Read the active calendar revision before loading settings. Defer the trip flags and ignored locations until planning, then check the full basis again inside the write transaction.

1. **Fetch** (`ics-fetch.ts`): `webcal://` → `https://`, HTTPS only, no embedded credentials, every
   resolved address must be public (checked in the socket `lookup` hook, so DNS rebinding cannot
   slip a private address in), at most 3 redirects (each re-checked), 8 s, 2 MB after
   decompression. [Batch fetching](server/calendar-feed.ts) uses conditional GET with `ETag` / `Last-Modified`. If a feed changes, reread unchanged feeds before rebuilding shared routes.
2. **Parse** (`ics-parse.ts`): top-level VEVENTs only (VALARM ignored), at most 10,000 retained events. Event dates and recurrence limits share [iCalendar time parsing](server/ics-time.ts).
   [Rule parsing](server/ics-rule.ts) rejects unsupported combinations. [Occurrence generation](server/ics-rule-starts.ts) uses [calendar dates](server/ics-rule-dates.ts) to apply accepted rules in the event zone within the [forecast window](server/calendar-window.ts).
   [Exception handling](server/ics-exceptions.ts) indexes extra and excluded instants once per series.
   Date-only exclusions follow the series zone. Moved instances retain their original key.
3. **Expand** (`ics-recurrence.ts`): yesterday through today + 10 days in the site zone. Supports
   `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY` with `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` (with ordinals for
   monthly/yearly), `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` (how Outlook writes "first Tuesday"),
   `WKST`, plus `RDATE`, `EXDATE` and `RECURRENCE-ID` overrides. Yearly `BYDAY`/`BYMONTHDAY` without
   `BYMONTH` cover every month. Anything else (`HOURLY`, `BYYEARDAY`, year-relative ordinals like
   `FREQ=YEARLY;BYDAY=20MO`, …) is counted as unsupported, not guessed, unless its `UNTIL` is
   before the window.
   Rules without `COUNT` jump straight to the window; each rule stops after 1,000 periods and the
   calendar after 2,000 instances. Zoned and floating times keep their wall clock across DST; a
   UTC (`Z`) `DTSTART` repeats at the same UTC time. Instances in a spring-forward gap are skipped
   and not counted toward `COUNT` (RFC 5545). A rule with an impossible `UNTIL` date, or a series
   with a `RANGE=THISANDFUTURE` override, counts as unsupported. TZIDs may be IANA, vendor-prefixed (`/mozilla.org/…/America/New_York`) or
   common Windows names; unknown ones use the site zone.
4. **Filter and attribute** (`calendar-trips.ts`): drops events with no location, virtual
   locations (meeting links, phone numbers, "Online", "WFH", …), `TRANSP:TRANSPARENT`, declined
   events, all-day and cancelled events, and ignored places. `#tags` in `SUMMARY`/`DESCRIPTION`
   pick every matching car. Each subscription stores its display color and the distinct configured
   car tags matched on eligible driving events in the last successful sync. No event-to-tag mapping
   or unknown tags are retained. A null list means no scan yet, an empty one means no matches.
   Unchanged feeds and failed syncs preserve the last result. Events with tags that match no car are skipped.
   Parse rich-text notes with `htmlparser2` so inline formatting preserves word boundaries
   and comments, attributes and styles cannot supply car tags. Skip subtrees marked
   `hidden` or styled with inline `display: none`. Numeric references such as
   `Room #204` count as tags only when configured on a car.
   Untagged events go to the car marked `isDefaultCalendarCar` (or the
   only EV job) unless the calendar is tagged-only. Starter cars are explicit defaults. Adding a
   second car preserves a legacy implicit default unless the owner chose otherwise. With multiple
   cars and no default, the forecast's optional `calendarSummary` prompts the owner to choose one.
   The web shows this summary across all cars, counting unfinished, included, routable trips. iOS
   counts each calendar’s trips itself and shows only `calendarAdvice`, the part that asks the owner to act.
   [Feed processing](server/calendar-feed.ts) shares parsing and car attribution with transient maps.
   Sync retries reuse expanded events and reapply the latest ignored locations for each subscription.
   Declined: owner email(s) are passed to `attributeTrips` so the calendar owner's `ATTENDEE`
   line decides when present (falling back to all-declined otherwise).
5. **Chain** (`trip-chainer.ts`): per car and site-local day, across the member’s calendars,
   Skip finished days before geocoding. Earlier stops on an active day still inform the route,
   then sync groups only upcoming stops by subscription for storage. Two events chain (A → B) when the gap is under 90 minutes or shorter than driving home and back; otherwise
   A → Home → B. Events whose home round trip exceeds their calendar's driving limit are kept with
   `over_driving_limit`; unresolvable places with `location_not_found`. Wall kWh =
   `(miles / efficiencyMiPerKwh) / chargingEfficiency`.
   [Route lookups](server/route-lookups.ts) geocode each address once per batch with up to six
   workers. Cars visiting the same coordinates share the two home legs. A map lookup failure
   skips that pin, while a routing error during sync preserves the previous plan.
6. **Store & prune**. [Forecast replacement](server/replace-forecasts.ts) checks the [planning inputs](server/forecast-basis.ts)
   under the calendar locks before recording fetches or changing trips. [Trip storage](server/forecast-trips.ts)
   maps readings and provides the energy fallback for older trips. [Pruning](server/prune-trips.ts)
   shares the replacement or unsubscribe transaction and folds finished trips' wall kWh (and
   prorated `dailyBaselineMiles`) into `VehicleSocSnapshot` (`estimated`, only when newer than the
   latest anchor), deletes finished trip rows (`end_at <= now`) so `SiteCalendarTripForecast` holds only
   the rolling 10-day forecast. Only previously stored trips contribute to the estimate.
   After a home move, a finished trip cannot contribute its old energy or return time.
   A fresh route from the same sync can still supply its energy. This avoids
   retaining processed identifiers. Replanning uses completed stops from the current feed transiently
   to route remaining legs for that car and day. An in-progress trip that started before the car's
   last drift estimate must still be in the live forecast. This prevents double counting an extended
   appointment but can omit a newly discovered trip already in progress. During a return drive,
   pruning keeps one return time per car and subscription without any stop details. Planning
   uses the latest return from active members only. The car's load profile stores the next cleanup
   deadline. The sweep deletes expired returns and advances the deadline to the next arrival.
   Old deadlines without a known subscription cannot constrain planning. Reads hide ended
   trips immediately. Physical cleanup runs on sync, forecast reconciliation, unsubscribe or the [scheduled sweep](#retention). Sync replaces future trips and records each fetch if
   `forecastBasis` is unchanged; otherwise re-plans (Maps results cached in memory), up to 3 times.
7. **Plan** (`charge-planner.ts`, `ev-calendar-forecast-service.ts`, `ev-charge-detection.ts`):
   Export cushion estimates split each half hour at solar, rate and billing boundaries. Historical grid flow fills uncovered time.
   Daily trip counts and energy include the viewer’s trips and other members’ visible future departures, grouped for other members by the home-local departure date.
   Coverage labels use the same departure dates and reserve ongoing shared demand immediately.
   When starting below the comfort floor, days without driving before the recovery deadline
   do not impose earlier deadlines on a replacement schedule. With daily mileage, keep today's
   deadline if feasible. Otherwise allow recovery overnight until the earlier of 8 AM and
   tomorrow’s first driving need. If Level 1 charging restores the floor by 8 AM and
   tomorrow has only usual mileage, the same session can continue past 8 AM just long
   enough to cover those miles within the target. Keep its original start and never
   extend through an absence or tariff gap. Count only priced time for recovery and split charges.
   A replacement that meets each deadline may move surplus charging to a later day.
   If both options fall short, preserve the recovery energy before the first trip.
   Charging and aggregate energy calculations still use all active household trips. The planner
   walks up to 10 days of daily driving + `dailyBaselineMiles` from the resolved `VehicleSocSnapshot`,
   finds deadlines `D1` and `D2` before dipping below `comfortFloorPct`, compares a full pre-`D1`
   charge against an urgent split (minimum for `D1` plus a 5% margin before departure, followed by a
   cheaper post-trip top-up to target when the same total energy saves at least `$0.50` and no
   cheaper pre-`D1` window fits the full charge), then repeats the home-window search through day 10.
   When filling several home windows backwards, skip gaps in the tariff and carry the
   unmet energy back to earlier priced hours. A continuous rate change still permits one session.
   Savings compare the cheapest fully priced home window with the latest fully priced one before departure.
   Later sessions follow `charge1` and `charge2` in `additionalCharges`. Each uses only the remaining
   export banks. If a block exceeds usable capacity, price a feasible home top-up, flag the charging
   stop and stop planning beyond that unknown charge. If charging after an earlier session
   leaves the car short, also try scheduling from now using the original export banks. Use that
   schedule only if it preserves earlier departures and adds more energy before the long drive.
   On either charging level, if the available hours cannot cover the drive and comfort floor, flag a stop
   even when the trip would fit a full battery.
   When this is the first session, the service
   returns it as `stopCharge` with `charge1: null` and `exceeds_capacity` so older apps still warn.
   A second window requiring a stop leads `additionalCharges` with `charge2: null`, keeping legacy
   details from showing dependent windows on their own. The service detects recent home EV-scale loads
   for 1-tap confirmation, and produces headless-safe DTOs + Bill Outlook totals (per-charge/day totals
   only; per-trip distances appear only on trip routes paired with MapKit / MapKit JS via transient
   in-memory `map-stops`).
8. **Hooks** (`job-sync-hook.ts`, [efficiency units](../load-planning/domain/efficiency-units.ts), `forecast-presentation.ts`): Smart Shift job
   updates record manual SoC anchors and force calendar re-syncs (`{ force: true }`) when driving
   settings change.

Plan edits (excluding a trip, ignoring a place, changing or deleting a calendar, and account
deletion removing a user's calendars from a shared site) lock the site's
calendar rows so they serialize with replacement. Member edits invalidate only that member’s
calendars. The privacy migration removes calendars and trips without a current member owner and drops ignored places whose owner cannot be established. Personal trip rows, ignored places, map stops and calendar settings stay with the
connecting member. The subscriptions endpoint also returns a read-only household summary.
Other members see only future departures, vehicle names and estimated energy. Shared charging
plans still account for all vehicles’ energy requirements. Car settings live on Smart Shift jobs; after changing a
car's efficiency or tags, sync with `{ force: true }`.

The first sync of each site-local day ignores the validators (the window moved); later syncs that
day get a 304 and cost no parsing or Maps calls. When any calendar changed, the unchanged ones are
re-read for that member. Each member’s routes are calculated separately to keep addresses private.
Overlapping trips for the same car across members can overestimate energy because each route starts
from home. If a calendar read earlier today fails, the member’s previous forecast is kept and
the next run retries; if one not read today fails, the others are planned without it and its stale
trips are cleared.

Changing or clearing the home coordinates marks existing trips with `home_changed`
in the same transaction. With a car configured, `hasStaleTripEstimates` hides guidance
while any active, non-excluded trip still has that mark, even if its destination was
unresolved or over the driving limit. Each feed clears its own warning by replacing or
removing those trips. Skipping a trip or editing a car can force a reparse without
invalidating distances. The household flag reveals no owner or event details.

## Temperature and driving energy

The server requests hourly 2 m air temperature in Celsius with the existing Open-Meteo
solar request. It uses the same home coordinates, UTC window (four forecast days), site
refresh lease and cache timestamp. The optional `temperatureC` map lives in the solar
cache's JSON summary. Each key is a UTC hour start in epoch seconds. A missing solar
setup, an old cache without temperature, a failed read, a future timestamp or data older
than six hours leaves the baseline intact. A missing or invalid hour affects only that leg.
No calendar fields or destination coordinates go to the provider.

`driving-temperature.ts` applies the [efficiency curve](../../../../../docs/superpowers/specs/2026-12-07-calendar-ev-charging-forecast-design.md#temperature-adjustment)
to the saved wall energy at planning time. One snapshot covers every car and preview pass.
A confirmed reading during an event leaves only the return portion. Completion still uses
saved baseline energy, so changing forecasts never rewrite settled battery deductions.
The optional `temperatureAdjusted` flag explains a 5% or greater increase on a visible
trip in iOS and beside the vehicle estimate on web. Anonymous demand has no trip flag.

## Retention

The calendar-retention trigger checks every minute, including while calendar fetching is paused.
It calls the authenticated route only when work is due. No owner session, feed fetch or routing
request is needed. Each pass starts up to 50 homes within 40 seconds. After a failed transaction the sweep defers that home’s
expired trips for 15 minutes. If the retry marker fails, the home stays due and cleanup continues for other homes. Physical deletion can lag the end time by the polling interval,
backlog or outages. Reads filter by end time independently.

The same locked transaction consumes the cached drive into the vehicle estimate, preserves an
active return boundary, deletes ended rows (including excluded or unrouted stops) and advances
the calendar revision to reject older plans. Future legs remain intact. A failed global cleanup counts toward the cron failure total without cancelling the other cleanup. The sweep separately clears
elapsed return boundaries and up to 1,000 obsolete processed hashes per pass, even without a
subscription. The shared-home migration deletes ignored places without an identifiable member owner.
The route reports aggregate counts only. Check for HTTP 503 and remaining due work after retries.

## Privacy and Apple Maps terms

- The `.ics` URL is a bearer secret: AES-GCM encrypted via `encryptSecret` in `../token-crypto.ts`
  with its row id as AAD. Only `listSubscriptionsForSync` decrypts it; responses show `urlHost`.
  Never log it. Key rotation re-encrypts it (`calendar-secret-backfill.ts`, run by
  `scripts/encrypt-tesla-tokens.ts`; see `Authentication.md`).
- Use calendar `GEO` or structured `geo:` coordinates first for `weatherLocation`. When missing, `weather-area.ts` looks up a U.S. ZIP area or city and state locally in the [2025 Census Gazetteer](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html). Rebuild the public index with `npx tsx scripts/build-weather-areas.ts` and `bsdtar`. Only the public index is cached on the server. Round them to hundredths of a degree before passing them through member-scoped transient stops. Keep them out of planned trips, storage and logs. Never use Maps results as a weather fallback.
- **Apple Attachment 6:** never persist geocoded coordinates, place payloads, addresses or route
  geometry. Optional `applePlaceId` and `applePlaceName` travel only with transient map stops.
  The label comes from Apple’s name or the first available address line, never the calendar title.
  `apple-maps-client.ts` and its `TripRouter` keep them in memory for one sync. Stored
  trips hold only a hashed UID (`eventUidHash`), a title of at most 60 characters with tags removed,
  distance, kWh, and a per-site salted location hash (for "ignore this place").
- Deleting a subscription removes its trips; deleting a car job removes its trips and charge
  snapshots; deleting an account removes the calendars that user subscribed, even on a shared site
  that stays (`account-deletion-repo.ts`).

## Apple Maps

`APPLE_MAPS_TEAM_ID`, `APPLE_MAPS_KEY_ID`, `APPLE_MAPS_PRIVATE_KEY` (`.p8` PEM). The client signs an
ES256 auth token (`../es256-jwt.ts`, shared with APNs), exchanges it at `/v1/token`, then calls
`/v1/geocode` (biased to the home with `searchLocation`) and `/v1/etas` (driving, 10 destinations
per call). A 401 refreshes the access token once; 429 surfaces as `maps_rate_limited`.

## Charge snapshots

`vehicle-soc-repo.ts` stores `VehicleSocSnapshot` rows (manual, estimated or measured). Phase 2's
estimated charge reads `latest()`; v2 telemetry webhooks write `confidence: 'measured'` rows to the
same table.

## Timeline baseline

See the [release checks](../../../../../docs/operations/smart-shift-timeline-release.md)
and [outcome monitoring and rollback](../../../../../docs/operations/observability.md#smart-shift-event-timeline-806).
The route owns terminal outcome logging. The planner and projection must stay read-only.

With `EV_TIMELINE_ENABLED=1`, a signed-in site member can POST
`{"vehicleJobId":"car-a","edits":[]}` as JSON to
`/api/site/[id]/ev-calendar/timeline`. To preview a session, send the vehicle ID, baseline revision, its
`previewToken` as `token`, focused `sessionKey` and up to 12 unique session edits.
A skip supplies kind and session key. A move also supplies a server-issued gap key.
The response includes the current scenario and alternatives. Refresh on 409.
The signed token pins the calculation time for at most five minutes.
The response is private and uncached. Disabled or unknown vehicles return 404.
Unreconciled driving or unavailable inputs return 503. Baseline projection invariant
failures return 500 and log `projection_failed`. Keep the timeline shell and offer Retry.
Preview can report `home_window_required` without disclosing any private absence times.

- `timeline-inputs.ts` loads saved inputs without seeding jobs, pruning trips,
  syncing calendars or requesting solar updates. The full forecast plans cars in
  display order. A timeline plans preceding cars once per request. Each alternative
  starts from their remaining export cushion and skips cars later in the order.
- `timeline-projection.ts` reconciles the selected car’s unrounded battery energy
  against the planner. It records settled balances once, credits overnight charging as time elapses and counts
  usual driving once. Shared driving contributes anonymous demand. Only the
  viewer’s trips carry trip IDs. Unknown levels after depletion or a required
  charging stop are null.
- `timeline-service.ts` computes the revision and tariff expiry once per request. Each option retains its own event expiry. It returns v1 points, keyed sessions, local day totals and
  stop warnings. `anchorAt` identifies the battery reading. `reasonTripId` is
  present only when a visible charge window has a single later trip at its
  deadline beyond the three displayed dates. `coverageEnd` is the last local date in the response. Check
  level availability separately. Treat keys as local to the revision and refresh
  by `validUntil` (at most five minutes after `asOf`). The endpoint logs outcomes,
  counts and timings without logging trip payloads or raw errors.

The [shared fixture](../../../../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/ev-timeline.json)
pins the wire format for both apps. The headless forecast and saved snapshots
continue to use their existing contracts.

## Tests

Unit and fixture tests sit beside each module (`npm test -- --run src/features/ev-calendar`). The storage
test, `ev-calendar-postgres.test.ts`, runs in the isolated PostgreSQL harness:
`npm run test:hold:postgres`.

To try a real calendar against Apple Maps without writing anything, run
`npx tsx scripts/ev-calendar-dry-run.ts --site <siteId>` with `EV_CALENDAR_ICS_URL` and the
`APPLE_MAPS_*` keys set (see the script header for flags). It prints each trip's title, miles and
kWh, never the URL or event locations.

The planner passes already computed driving demand to Core through `charge-window-rules.ts`.
Core prices the overlap with each tariff, expires the export cushion at the cycle boundary,
compares candidates and projects battery headroom. TypeScript owns the calendar, availability,
bank keys and household ordering. Regenerate with the [Web build instructions](../../../README.md#shared-smart-shift-rules).

[Calendar settings](components/EvCalendarSettings.tsx) owns form state and action feedback. Its [client](components/settings-client.ts) handles subscription requests and ignored places. Only creation sends the private feed URL.

[Calendar subscriptions](server/calendar-subscriptions.ts) owns feed storage and its shared summary columns. Only the sync read selects encrypted URLs, HTTP validators and the owner email. Forecast reads report whether the household has active calendars even when the viewer has none. Subscription, trip and ignored-place edits use the same [site edit transaction](server/calendar-transaction.ts) to invalidate only the editor’s feeds.
