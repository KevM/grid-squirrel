# Smart Shift

Smart Shift owns the recommendation for when to run one. The [site page](../../app/site/%5Bid%5D/page.tsx) verifies site access, reads the browser's job selection and supplies the member lookup and background scheduler.

## Entry points

| Caller | Import | Responsibility |
| --- | --- | --- |
| Site page | [loadSmartShiftTab](server/load-smart-shift-tab.ts) | Assemble the recommendation, presentation and optional calendar forecast |
| Smart Shift API and job update handlers | [evaluateSmartShiftForSite](server/evaluate.ts) and [buildSmartShiftPresentation](presentation/build-presentation.ts) | Evaluate and format a recommendation without loading the whole tab |
| Job handlers and calendar services | [SmartShiftJobsRepo](../load-planning/server/jobs-repo.ts) | Persist settings and seed jobs |
| Browser and server | [jobs](../load-planning/domain/jobs.ts) and [job selection](domain/job-pick.ts) | Validate settings and interpret the per-browser selection |
| Billing, household patterns and EV planning | [Contracts](../load-planning/contracts.ts) | Import planning types without loading the [Wasm adapter](../load-planning/server/wasm.ts) |
| Site tab shell | [SmartShiftView](components/SmartShiftView.tsx) | Render the [view model](view-model.ts) and handle client updates |

## Presentation

[The presentation model](presentation/presentation-model.ts) defines what the chart and details panel receive. [Period usage](presentation/period-usage.ts) groups each run by rate period, using one period index for the bars, table and [cost breakdown](presentation/cost-breakdown.ts). [Recommendation explanations](presentation/recommendation-explanation.ts) and rate bars share the largest draw, totals and period lookup for each choice. Ties keep the earliest draw. The original timeline determines rate precedence. Chronological order determines names and grouping. [Rate bars](presentation/rate-bars.ts) chooses badges and describes both choices. [The bank chart model](presentation/bank-chart-model.ts) supplies the SVG, period buttons and selected explanation from the same columns. [Geometry](presentation/bar-geometry.ts) positions the bars for the selected choice and available height.

## Why the loader exists

A recommendation and an EV forecast need the same billing, household pattern, weather and job data. The loader starts each read once and passes both consumers the same promises and timestamp. A failed weather read logs `site.forecast.failed` and supplies the same baseline to both. A failed calendar forecast leaves the recommendation available. Stale calendar sync runs in the background.

The [page tests](../../app/site/%5Bid%5D/page.test.ts) check these request boundaries. Tests next to the evaluator exercise the calculation through Wasm. The [calendar module](../ev-calendar/README.md) owns trip processing and the charging plan. It can read jobs without calling the tab loader. [Generated job rules](../../../README.md#shared-smart-shift-rules) stay shared because both planners use them.

ESLint rejects direct imports of server modules, the database pool, PostgreSQL and Node built-ins from the feature's browser-facing files. Keep HTTP and database concerns out of those files even when adding a new helper.

## Job editor

[Manage Jobs](components/ManageJobsDialog.tsx) owns navigation and save requests. Each edit or template opens a fresh [job draft](domain/job-draft.ts). [Job fields](components/JobFields.tsx) display that draft. Keep the exact driving efficiency separate from the rounded value shown when switching units.

## Job writes

The [job request handler](../../app/api/site/%5Bid%5D/jobs/job-request.ts) owns origin, media type,
access and HTTP responses. [Job commands](server/job-commands.ts) coordinate Load Planning writes
and EV calendar invalidation. Keep this orchestration here so neither shared feature needs to
import Smart Shift. A failed calendar refresh is logged separately from a successful write.

[Job selection](presentation/job-selection.ts) reconciles server renders and in-flight replies with the job on screen. The [pricing client](components/pricing-client.ts) owns pricing reads and job write payloads for the view and background revalidation. The view controls charge edit debounce and pricing replies. [EV forecast state](components/use-smart-shift-forecast.ts) owns deferred calendar reads, retries, and reconciliation with charge confirmations. Both background and explicit reads verify the site before updating the card.
