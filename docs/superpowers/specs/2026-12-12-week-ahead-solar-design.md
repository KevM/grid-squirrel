# Week-ahead solar on iOS

Status: draft for approval · 2026-12-12

## Why

The app already plans ahead: Smart Shift looks 7 days out, and the EV calendar plans further. But
nothing shows the owner that, and the phone only fetches about 3 days of solar forecast. The owner
wants a view that says **"we know what's coming"**. It isn't a to-do list. It gives the feeling of
how the week is shaping up: will solar cover our usual use, fall short, or over-produce a lot? A
curious owner can follow along with the same week the app sees.

Showing a forecast line on past days came up and was dropped. It would only be there to match
Today, and long-term forecast tuning isn't a goal.

## Goals

- A **"Next 7 days"** card on iOS Home, under the Today card: one bar per day for forecast solar
  kWh, with a tick for usual daily use. A one-line summary sits on top (for example "Solar should
  cover about 95% of your usual use").
- Tapping a day opens the **day screen for that future day**: the hourly solar forecast and usual
  hourly use, with no actuals.
- The phone's forecast reaches a full week, so Smart Shift's existing promise ("Solar follows your
  solar forecast for the next 7 days…", `LoadTimingForecastEstimator.swift:131`) becomes true. Smart
  Shift weights later days less, by measured amounts.
- One forecast on the phone. The week card, the day screen and Smart Shift all read the same batch.

## Non-goals

- Forecasts on past days, or storing forecasts in day records.
- Web or TRMNL versions. The server keeps its 4-day request.
- Showing planned Smart Shift jobs or EV charges on the card.
- A weekday/weekend split of usual use.
- Turning on the **previous**-day arrow. That is the separate "Past days on iOS" item in `TODO.md`.

## Anti-goals (a failure even if it works)

- **Two forecasts on one phone that disagree.** The week card must not have its own fetch or
  cache.
- **More provider calls.** Still one Open-Meteo call per refresh, under the existing ledger,
  budget and backoff.
- **Server work.** Nothing new runs on the server, in keeping with moving work off it.
- **False precision.** Days 5–7 must look less certain than tomorrow.
- **A Smart Shift that trusts a week-out forecast as much as tomorrow's.**

## Evidence: the lead-time back test

The weights and correction rules below come from a back test (research kept out of the repo, in
`.forecast-compare/backtest-leads-results.md`). It used Open-Meteo Previous Runs forecasts made 1–7
days ahead, at four sites, over 1,677 site-days (one site has nearly three years). Forecasts were
corrected with the product's rules and compared with the 28-day history median and with mixes of
the two.

- The forecast beats history at every lead day, but the margin shrinks. Pooled daily error goes
  from 15.5% against 27.7% at lead 1 to 28.8% against 30.4% at lead 7, and the forecast wins on 65%
  of days at lead 1 but only 52% at lead 7.
- The best forecast share is 100% for leads 1–2, about 75% for leads 3–5, and about 50% for leads
  6–7 (hourly error already favours 50% from lead 4).
- **Reusing the day-ahead correction for lead 2+ can backfire.** At one site, Open-Meteo's lead-1
  forecast runs about 18% below its lead 2–7 forecasts, likely because a different model serves the
  first day. The day-ahead factor pushed that site's later days about 20% high (25% error, against
  15% raw). A factor trained on lead-2+ captures gave 11%. Pooled, the lead-2+ factor matches or
  beats the day-ahead factor at every lead from 2 on.
- Limits: four sites, solar only (no home usage), and a fixed lead rather than one forecast issued at
  one moment. A solar-only weekly overestimate test couldn't judge Smart Shift's 3 kWh safety margin.
  Mixing in the forecast reduced the worst-case misses at three of four sites; the fourth was the
  correction issue above.

"Day N" below counts site-local calendar days from the fetch: day 1 is today, day 2 is tomorrow.
Lead ≈ day − 1.

## Current state (what this touches)

- **Fetch:** `OpenMeteoClient.url` asks for `past_days=2, forecast_days=4` in UTC days
  (`PWUsageCore/SolarForecast/OpenMeteoClient.swift:111`). The web builds its own URL
  (`cmd/next-app/src/lib/open-meteo-client.ts:100`). Both request builders on the phone set the
  required window to the end of tomorrow (`DashboardCoordinator+AutomaticForecast.swift:127`,
  `PWUsageAppModel+BackgroundForecast.swift:51`). `OpenMeteoWeather.intervals` rejects responses over
  240 hourly rows (line 69) and drops every hour after the day following that window (lines 77–78),
  so the batch ends around day +2 whatever the request asks for. Batches are cached by
  `SolarForecastAutomaticCache`, keyed by site, provider and cache revision.
- **Correction:** `SolarForecastCohortCorrection.apply` uses `sameDay` for lead ≤ 0, `dayAhead` for
  lead 1, and identity for lead ≥ 2 (`SolarForecastCorrection.swift:147`). PWUsageCore also compiles
  to Wasm for the web (`cmd/next-app/scripts/build-pwusage-core-wasm.sh`), so this code is shared with
  the server forecast. The parity fixture and notes are in
  `docs/plans/2026-11-29-ios-web-solar-forecast-parity.md`.
- **History:** `SolarForecastHistory.record` keeps every fetched hour for 17 days. Training reads only
  same-day and day-ahead hours.
- **Usual use:** `coordinator.householdPattern` (`LoadTimingForecastEstimator.PlanningContext`) is
  one typical day of half-hour slots built by the server from the last 28 days. It holds the median
  `homeKw`, typical solar and grid export, and a 1-in-4 "dull day" profile. The phone also keeps its
  own energy history (`coordinator.todayFlowDay` and solar actuals are read from it).
- **Smart Shift:** `forecastWindow` is 7 days. In forecast hours the flow is forecast solar minus
  pattern home and battery. Past forecast coverage it uses typical grid export from history. The
  cautious run moves forecast solar toward `cautiousPowerKw`, which Open-Meteo never sets, or moves
  history toward the dull day by 1/√7 (`LoadTimingForecastEstimator+Model.swift:197`).
- **Day screen:** `DayEnergyView` shows today only. The ‹ › arrows are built but hidden.
  `DayChartModel` draws the forecast only on today, as hourly points at each interval's **start**,
  joined by straight lines.

## Approaches

- **A. Extend the phone's single fetch to a full week. Chosen.** It's one forecast and one call per
  refresh. The card and Smart Shift agree, and it makes Smart Shift's 7-day promise true. Smart Shift
  changes deliberately for job windows past day 3.
- **B. A separate, less frequent week fetch for the card.** Rejected. It brings back two forecasts on
  one phone that disagree for days 1–3, and it doubles calls.
- **C. Forecast for days 1–3, typical solar for days 4–7.** Rejected. Most of the "week ahead" would
  be history, which works against "we know what's coming."

## Design

### 1. Forecast reach (PWUsageCore, iOS only)

- iOS asks Open-Meteo for **`forecast_days=9`** (`past_days` stays 2). *Builder check finding, my
  call:* 8 days leaves day +7 partial for part of the day in Honolulu and all day in UTC+14. Raise the
  `count <= 240` sanity limit to fit the larger response (264 rows), with some headroom.
- **Separate the required window from the hours kept.** The required window stays through the end of
  tomorrow, and a batch missing those hours is still rejected. The kept hours extend to the end of day
  +7, site-local. Missing or short hours after tomorrow don't reject the batch; the card shows only
  the days that are covered.
- The web request is a separate builder and stays at 4 days.
- **Bump the cache revision** (or equivalent) so a cached short batch is refetched once.

### 2. Correction groups (shared PWUsageCore, also Wasm)

- Add a third group, **`laterDays`**, for lead ≥ 2, alongside `sameDay` (lead ≤ 0) and `dayAhead`
  (lead 1). It is trained exactly like the others (same pairing, five-sample rule, cohort fallback,
  clamps), from raw captures whose target hour was 2 site-local days after the fetch.
- **Until `laterDays` has eligible pairs, lead ≥ 2 stays uncorrected (identity)**, as today, not
  `dayAhead`. The back test shows `dayAhead` can bias later days.
- Training still never uses corrected output.
- This is shared code. The web forecast's lead-2+ hours get the same group: the server's
  `SolarForecastHistory` adds a `later_days` cohort (one more row per local day). Update the parity
  fixture, the parity notes and the server repo tests in the same PR. *My call:* this is a small
  change to existing server code and adds no new server work, so it doesn't cross the "no server
  work" anti-goal. If that's unwanted, the web can keep identity for lead ≥ 2 by passing no
  `laterDays` training.

### 3. History

- `SolarForecastHistory.record` stores only hours through the **end of day +3** (lead ≤ 2),
  site-local. That's enough to train all three groups, and it keeps `history.json` from growing with
  the longer batch.

### 4. Smart Shift weighting by lead

- Forecast weight by site-local day from now: **days 1–3: 100%, days 4–5: 75%, days 6–7: 50%**, then
  history only past the 7-day window, as today. The weights are named constants with a comment
  pointing at the back test.
- **Typical run:** in a weighted hour, net export = *w* × (forecast solar − pattern home − pattern
  battery) + (1 − *w*) × typical grid export from history. Physical surplus mixes the same way.
- **Cautious run:** the history side uses the existing dull-day move (typical + (dull − typical)/√7).
  So in days 4–7 the safety check keeps (1 − *w*) of its cloudy-week margin, instead of losing it
  entirely when the forecast reaches those days.
- If an hour lacks either side (no pattern slot, no history value), use whichever side exists at
  full weight. If neither exists, keep today's `nil` behaviour.
- Update the assumption text, for example "Solar follows your forecast for 3 days, then a mix of your
  forecast and your last four weeks through day 7, then your last four weeks through the bill date."
  Follow `docs/voice-and-terms.md`.

### 5. Week summary model (PWUsageCore, pure and testable)

A new value type, built from the published forecast intervals, a usual-daily-use figure, the site
time zone and now:

- **7 days**, tomorrow through day +7, site-local. Each day has the forecast solar kWh (corrected
  intervals clipped to that local day), a confidence tier (tomorrow through day +3 full, days +4 to +7
  faded), and whether the day is fully covered.
- **Usual daily use (kWh), worked out on the phone:** the **median of daily home totals** over the
  last 28 complete site-local days of the phone's own energy history, skipping days with missing
  readings. It's the same for every day. Smart Shift keeps its per-slot pattern. This figure is only
  for the card and the summary line, because summing per-slot medians drops loads that run on fewer
  than half of days (EV charging, for example) and reads low.
- **Summary line inputs:** the week's forecast total ÷ (usual use × covered days), plus the count of
  days well over or well under usual use. The builder chooses thresholds and copy (voice guide).
- **Gaps:** if history is too thin for usual use (say, under 7 good days), show bars without the tick
  and a solar-only summary. With no usable forecast, show no card.
- Today is excluded. The Today card above already covers it.

### 6. Home card (app)

- A **"Next 7 days"** section below Today in `DashboardView`. It contains the summary line, the
  7-day bar chart (Swift Charts, solar color, bars faded by confidence tier, a dark usual-use tick
  across each bar, weekday labels), and a small legend. The look follows the chosen brainstorm
  mockup (daily bars with a usage tick).
- Each bar opens `DayEnergyView` for that date. VoiceOver reads each day, for example "Tuesday,
  about 9 kWh of solar, under your usual 28."
- It shows once a forecast is published. Demo mode needs a demo forecast and history that cover 7
  days.

### 7. Future days on the day screen (app + PWUsageCore)

- `DayEnergyView` takes a date. The **next** arrow is turned on up to today + 7, and from a future
  day it steps back toward today. Opening from the Today card still lands on today. The previous
  arrow before today stays hidden.
- For a future day, `DayChartModel` builds a chart with **no readings**: the hourly forecast curve
  (the corrected forecast the card uses) plus a usual-use line from the household pattern's `homeKw`
  slots, over the whole day. The totals tiles become forecast solar and usual use, labelled as
  expected, not measured. *My call:* the hourly line uses the pattern because the chart needs a daily
  shape. Its total can read lower than the card's tick for the reason given in section 5. If that
  mismatch is confusing, scale the line so it sums to the card's figure.
- **Fix the plotting offset while here.** Each interval's power is computed for the middle of the
  hour (`OpenMeteoWeather.swift:99`) but drawn at the interval start, so the iOS curve is about 30
  minutes early (web plots midpoints, `today-chart-forecast.ts:44`). Plot at the midpoint on today and
  on future days, and make the drag readout match the line.

## Separate fix (not in this work)

- **EV planner half-hour lookup:** `charge-planner.ts:211` looks up forecast power by exact half-hour
  start, but intervals are hourly, so every :30 slot misses and falls back to the usual pattern. Fix
  on its own.

## Constraints

- Open-Meteo is free and keyless. Requests go through the phone's existing request ledger and 429
  backoff. The response grows to 11 UTC days of three hourly variables, which is acceptable.
- iOS CI runs `swiftformat --lint` and `swiftlint --strict`. Warnings fail the build.
- The beta app has no compatibility requirement for old builds.
- Changing PWUsageCore changes the web Wasm. Rebuild it and run the web tests, including the parity
  fixture.
- Keep `PWUsage/Views/Day/README.md`, `PWUsageCore/SolarForecast/README.md` and the parity notes
  accurate in the same change.

## Calls made during the write-up (for review)

- 9 forecast days and a raised row limit, instead of 8 (time-zone coverage).
- Lead ≥ 2 stays uncorrected until `laterDays` has training pairs.
- The web gets the `laterDays` cohort too, through the shared code and one more history cohort row.
- History keeps hours through day +3.
- The usual-use tick needs at least 7 good days, or it's hidden.
- The future-day hourly use line comes from the pattern and may total less than the tick.

## Left to the builder

- Exact summary-line copy and over/under thresholds (within the voice guide).
- Bar chart styling details, empty and partial-coverage states, and the card's loading placeholder.
- Whether the future-day readout interpolates, or both the readout and the line step.
- Test layout, following the existing PWUsageCore SolarForecast, LoadTiming and DayChart suites.
