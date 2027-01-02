# Solar

Solar owns panel layout, generation forecasts, panel health, savings and payback. Start with the question the caller needs answered.

| Question | Entry point |
| --- | --- |
| Which panels should the model use? | [Effective layout](domain/effective-layout.ts) gives manual systems precedence. It can use the largest detected plane to fill missing angles. A detected layout on its own requires usable confidence. |
| Is an imported layout valid? | [Setup uploads](domain/setup-upload.ts) validate [locations](domain/layout-validation.ts), [manual systems](domain/manual-layout.ts) and [detector output](domain/detected-layout.ts) independently. A rejected group leaves valid groups available for merge. [Location changes](server/layout-location.ts) and [phone imports](server/layout-import.ts) lock the same row before deciding what changed. An accepted location invalidates calendar routes and solar forecasts together. Import applies [phone setup merge rules](domain/setup-merge.ts) under a row lock. [Detection attempts](server/detection-attempt.ts) guard against stale coordinates and retain usable results on failure. Imports and layout edits share the [forecast invalidation transaction](server/layout-transaction.ts). |
| What should the Solar System screen show? | [System body](server/solar-system-body.ts) assembles the data, including onboarding restarts. [Layout responses](../../app/api/site/[id]/solar-layout/response.ts) keep import feedback out of the system ETag. [System state](presentation/solar-system-state.ts) selects the phase, actions and banner visibility. [Presentation](presentation/solar-system-presentation.ts) formats the result. [Onboarding rules](domain/onboarding-state.ts) define active imports and when the banner and settings may start them. [Day ledger](domain/day-ledger.ts) preserves the positions of missing days. |
| What will the site produce? | [Forecast service](server/solar-forecast-service.ts) serves Bill, Smart Shift, EV planning and Live. [Demand tracking](server/forecast-demand.ts) excludes busy sites before the batch limit. [Refresh leases](server/forecast-lease.ts) coordinate both first fetches and cached forecasts. [Cache decisions](server/forecast-result.ts) govern reads and lease contention. [Refresh execution](server/forecast-refresh.ts) shares work by site and revision, then checks the layout timestamp before saving. Use the read-only option to avoid demand writes and refreshes. |
| How did the system perform? | [Analysis service](server/solar-analysis-service.ts) refreshes stored [snapshots](contracts/solar-analysis-contract.ts) in the background. [Input revisions](server/analysis-inputs.ts) gate recomputation. Claims carry only the site, lease and revision. Each eligible phase loads its own cache on demand. [History reads](server/solar-analysis-history.ts) use the [archive](../../lib/history-archive/README.md). |

## Analysis checkpoints

[Phase planning](server/analysis-phases.ts) checks eligibility before reading month digests. Savings waits for completed health work so it can use measured aging. A checkpoint carries caches and statistics without a publishable snapshot.

[Panel health](server/solar-analysis-health.ts) caches completed months by year. [Savings](server/solar-analysis-savings.ts) caches billing cycles. Both phases share the [refresh budget](server/analysis-budget.ts) and [cache key encoding](server/analysis-cache-key.ts). [Monthly storage](server/health-months.ts) checks the published timestamp and only writes new or changed months, including corrections from earlier checkpoints. Preserve valid later years when pausing for the next invocation.

## Forecast storage

[Configuration](server/forecast-configuration.ts) fingerprints the layout. [Forecast correction](server/forecast-correction.ts) records raw history and applies actuals before the service conditionally saves the result. The cache, Smart Shift and EV planning share [forecast freshness](domain/forecast-freshness.ts). Refresh at three hours and allow a matching forecast through six hours.

The [cache repository](server/solar-forecast-repo.ts) owns leases, demand and cache writes. It returns due sites with time zones in refresh order. The [forecast batch](server/forecast-batch.ts) preserves that order and stops at the time budget or a provider deferral. [Cache rows](server/forecast-cache-row.ts) encode intervals. [Forecast history](server/forecast-history.ts) merges the [local-day groups](domain/forecast-cohorts.ts) used for correction. Keep UTC hour keys through daylight saving changes. The [Open-Meteo ledger](server/open-meteo-ledger.ts) enforces a shared request budget across sites.

## Boundaries

Keep HTTP authorization in the site routes. Browser components consume the [layout](contracts/layout.ts), [forecast](contracts/forecast.ts) and snapshot types directly. Domain rules run without database access. Manual validation and forecast configuration share a single lazy [embedded Swift module](domain/layout-rules.ts). Core selects the layout, sets angle defaults, computes capacity and sums complete inverter ratings. These decisions do not load the server Wasm bundle. Forecast refreshes and historical weather analysis have different schedules and caches. The [snapshot lifecycle](../../../README.md#solar-analysis-snapshots) describes checkpoint and lease behavior.

## Verification

From the web app, run the feature tests with the current Swift Wasm build. The replay tests read the same fixtures as the iOS app.

- `npm test -- --run src/features/solar` checks the component, domain, service and Wasm behavior.
- `npm run test:compact -- src/features/solar/server/solar-analysis-service.postgres.test.ts src/features/solar/server/solar-health-month.postgres.test.ts` exercises analysis and monthly storage.
- `npm run test:hold:postgres` includes the forecast lease and cache tests.

The location picker and initial dashboard setup use the [home location client](home-location-client.ts). Search labels remain local to the picker. Save the country code only when present.

## History onboarding

The [onboarding service](server/history-onboarding-service.ts) runs both the scheduled walk and
interactive steps. Both hand a lease to the [claimed step](server/claimed-onboarding-step.ts), which persists checkpoints, pauses and retries after [filling a slice](server/history-slice.ts). The slice owns connection repair, import limits and the contiguous archive scan. The [range planner](domain/history-range.ts) bounds each slice and advances through contiguous stored days only as far as the next checkpoint. [Checkpoint assessment](server/history-checkpoint.ts)
classifies a ledger once per checkpoint and evaluates the layout retained by storage. Retries retain the last assessed ledger
and use the [retry policy](domain/onboarding-retry.ts) for partial or busy imports. Tesla throttling
also records the provider deadline against the connection owner. The API reports that deadline separately. The banner shows the later of the site and connection deadlines. The [progress contract](contracts/history-onboarding.ts) is shared by the banner, checkpoint logic and persistence.
[Onboarding persistence](../../lib/history-onboarding/index.ts) serves Solar, full history and Tesla reconnection. [Lifecycle](../../lib/history-onboarding/lifecycle.ts) owns starts and resets, [claims](../../lib/history-onboarding/claims.ts) coordinate interactive and scheduled work, [progress](../../lib/history-onboarding/progress.ts) handles checkpoints and reconnection, and [history reads](../../lib/history-onboarding/history.ts) supply coverage and retry times.
The [PostgreSQL tests](../../lib/history-onboarding-postgres.test.ts) cover competing leases, reconnection and location resets.

The [foreground poller](components/onboarding-poller.ts) owns step timing, visibility, cancellation and server backoff for both the site banner and settings. Settings edits supersede stale step results. The banner owns server-view refresh notifications.
