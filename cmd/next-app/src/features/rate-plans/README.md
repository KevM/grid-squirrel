# Rate plans

Start with `components/TariffList.tsx` for the plan list, `RatePlanChangeDialog.tsx` for editing and `TeslaSyncDialog.tsx` for reviewing a write to Tesla. The editor and AI handoff share stale-review handling through `components/rate-plan-client.ts`.

- `contracts/tariff-contract.ts` defines the browser and HTTP types, including sync preview, adjustments, problems and outcomes. Browser code must be able to describe a sync without importing a Tesla client or repository.
- `domain/rate-plan-editor.ts` owns schedule and price drafts. [Plan dates](domain/rate-plan-dates.ts) shares start limits with server validation and indexes gaps by period. [Review state](domain/rate-plan-review.ts) handles preview and apply transitions independently of the schedule engine. Use `domain/rate-plan-eligibility.ts` to determine available sources.
- `presentation/rate-plan-presentation.ts` formats plan dates, ranges and sync status.

[Period lists](components/RatePlanPeriods.tsx) place edit and gap actions on actual and comparison plans. [Plan details](components/RatePlanDetails.tsx) render source, verification, prices and schedules for both.

## Timeline operations

[Timeline operations](server/timeline-operations.ts) lists the server entry points. [Timeline reads](server/timeline-reads.ts) assemble history, conversion and handoff inputs. [Utility commands](server/utility-commands.ts), [selection commands](server/selection-commands.ts) and [system costs](server/save-system-costs.ts) return a fresh timeline after writes. Within the feature, import the underlying module directly to keep dependencies one-way.

## Importing Tesla rates

[Version storage](server/store-tesla-version.ts) locks the site, deduplicates content and queues repricing in one transaction. [Plan placement](server/tesla-plan-placement.ts) decides which days may switch automatically. [Billing reads](server/tariff-repo.ts) include old versions because historical energy rows still reference them.

## Restoring Tesla rates

[Selection spans](server/selection-spans.ts) split a displayed plan at saved original boundaries.
[Restoration](server/tariff-restoration.ts) records the covered parts of each original and resolves
them when the owner restores a plan. [Inclusive site dates](domain/period-dates.ts) split periods for review and restoration. AI previews and selection retries also use them to check for gaps and overlaps across a complete date range.
Preserve the distinction between the selection that replaced a plan and the original Tesla selection.

## History and selection

[Utility reads](server/site-utility-reads.ts) load the site’s utility and rate country. The country endpoint and timeline use [one response mapping](server/rate-country-response.ts). [Active actual plan](server/active-actual-plan.ts) requires coverage on the requested date for Tesla sync. A gap cannot borrow a neighbouring plan here.

- [Schedule rows](server/schedule-row.ts) share rate inheritance and numeric conversions between billing and version reads. [Reattribution status](server/reattribution-status.ts) formats queue dates and hides idle jobs from both timeline and status responses.
- [Timeline reads](server/load-timeline.ts) fetch the latest Tesla version and its upgrade notice together. [Selection audit](server/selection-audit.ts) joins originals and viewer-specific verifications by selection ID.
- [Effective period selection](domain/effective-period.ts) selects the covering plan, then the nearest prior or earliest plan for gaps. Billing, display and export-rate comparisons share this choice. [Tariff date reads](server/tariff-date-reads.ts) load missing versions once for history, projections and repricing. They are independent of the editing repository. [Timeline response assembly](server/timeline-response.ts) assembles the response. [Period rows](server/period-row.ts) resolve ownership, dates and bill verification for both timeline periods and review snapshots.
- `domain/tariff-timeline.ts` owns calendar spans and schedule validation. [Day windows](domain/day-window.ts) split overnight ranges for validation, storage, comparison and Tesla sync. [Schedule conversion](domain/tariff-schedules.ts) projects stored rules into weekday, weekend and day-specific rates for review and Tesla sync. `domain/tariff-estimates.ts` fits estimates around protected spans.
- `server/store-tesla-version.ts` stores [append-only tariff versions](../../../../../DesignDecisions.md#2-append-only-tariff-versioning). Use `server/tariff-selection-service.ts` for preview and selection. Direct selections, reviewed changes and [AI imports](server/apply-handoff.ts) share a [selection transaction](server/selection-transaction.ts). Lock the site before review, queue affected actual history before commit and invalidate changed sites after release.
- [Tariff graph storage](server/tariff-graph.ts) reads and appends complete versions. [Period storage](server/tariff-period-store.ts) uses one read and mutation path for actual and comparison periods. [Estimate storage](server/tariff-estimate-store.ts) reconciles automatic spans. [Estimate protection](server/estimate-protection.ts) defines what cron and country changes can replace. Owner selections and edited periods protect source history across both timelines. [Selection storage](server/tariff-selection-store.ts) records choices, verifications and revisions. Pass the caller’s transaction client to each write.
- [Period commands](server/period-commands.ts) handle create, update and delete for both timelines. Actual edits preserve originals, heal Tesla coverage and queue affected history. Comparison edits refresh reference estimates only. Both use [manual period creation](server/period-create.ts) to append versions and enforce period limits. They use [period patches](server/period-patch.ts) to validate protected edits, reuse or append a tariff version, record the selection with its original source details and replace spans. They share [the period transaction](server/period-edit.ts) for site locking, revision updates and cache invalidation after commit. Reload the timeline after releasing the connection.
- [Selection retries](server/selection-retry.ts) check whether a reviewed change already landed and whether newer activity superseded it. The [retry reader](server/selection-retry-records.ts) loads the selected revisions and their bill verifications in two queries on the same transaction. [Selection writes](server/apply-selection.ts) apply the choice on the caller’s transaction. [Fixed comparisons](server/fixed-comparisons.ts) use that same write path and preserve earlier days when a followed plan changes.
- AI-assisted imports use `server/tariff-ai-handoff-service.ts`. Both initial review and the locked commit use the same preview builder in `server/tariff-ai-preview.ts`. Pass spans into that builder so it never needs to start its own transaction.
- [History repricing](domain/history-repricing.ts) expands date ranges for preview and queued work using the same fallback pricing rules. `server/tariff-reattribution.ts` applies queued changes to history. Run `npm run test:hold:postgres` for the timeline and selection audit database tests.

## Reviewing a change

[Handoff review](domain/handoff-review.ts) clears acknowledgements when input or preview changes. The dialog drops superseded preview responses with the same request guard as public plan search.

[Selection periods](server/selection-period.ts) apply the same verification and layout rules to new plans and Tesla restorations.

The preview and [locked commit](server/commit-reviewed-selection.ts) share [candidate construction](server/selection-candidates.ts) and [snapshot reads](server/selection-snapshot.ts). Read the spans again under the site lock before accepting a review hash.

[Request validation](domain/selection-request.ts) checks the candidate and requires explicit dates.
[Season comparison](domain/season-comparison.ts) aligns before and after prices on the same
[366-day calendar](domain/season-calendar.ts) used by validation and Tesla sync. [Rate precision](domain/rate-precision.ts)
keeps review and export rounding consistent. The [preview](server/tariff-selection.ts) resolves affected
intervals and passes the reviewed inputs to the [review hash](server/review-hash.ts).

## Tesla sync

Use `server/tesla-tariff-sync-service.ts` for preview and commit. [Preparation](server/prepare-tesla-sync.ts) builds the payload and fingerprint shared by preview and commit. [Failure classification](server/tesla-sync-errors.ts) distinguishes definite refusals from ambiguous writes that require a read-back. The repository records attempts. The importer passes fresh site information to `server/settle-tesla-sync.ts`, which compares each outstanding attempt against its original payload.

[Season calendar](domain/season-calendar.ts) defines inclusive dates and leap-day coverage for validation, Tesla sync, comparison and billing. `domain/tesla-plan.ts` validates, adjusts and compares rates and builds the outbound payload. `server/tesla-tou-sync.ts` parses the stored tariff once, retaining the weekday-specific flag alongside the projected seasons. A weekday/weekend summary alone cannot establish a match.

Use [calendar days](../../lib/calendar-day.ts) for plain day arithmetic and site-local labels shared with history sync. Keep tariff-specific validity rules in the timeline.

## Utility estimates

[Utility requests](../../app/api/site/[id]/utility/utility-request.ts) share site access, eligibility checks and service error responses. History reads allow read-only access. Plan selection and utility searches require write access.

[Selection service](server/tariff-selection-service.ts) loads fresh site context and validates each preview and commit. [Public selection](server/public-selection.ts) owns utility matching, monthly usage and revision expansion before the site lock. The locked commit still checks the reviewed inputs.

[Conversion and matching](domain/urdb) translate utility rates into tariff seasons and compare revisions. [Public plan conversion](server/public-rate-conversion.ts) records currency checks, approximations and export provenance. Selection, history and estimates share [revision rules](server/urdb/revisions.ts), [monthly usage](server/urdb/monthly-usage.ts) and a [request-local client](server/urdb/memoised-api.ts). [Estimate previews](server/urdb/estimate-preview.ts) read a snapshot and calculate proposed changes. Only the [job](server/urdb/estimate-job.ts) claims work and applies those changes. [History candidates](server/urdb/history-candidates.ts) and [expansion](server/urdb/history-expand.ts) serve selection previews. The [URDB client](../../lib/urdb/client.ts), provider types, utility aliases and recorded fixtures stay shared.

[History input rules](domain/urdb/history-periods.ts) validate dates and fixed comparisons before
any provider requests. The [history service](server/urdb/history-service.ts) loads the same eligible
utility and site-local history window for previews and saves. Expand actual rates before comparison
rates under one deadline. [History writes](server/write-rate-history.ts), [country changes](server/write-rate-country.ts) and
[utility settings](server/write-site-utility.ts) share a [transaction](server/utility-transaction.ts).
[Affected history](domain/affected-history.ts) combines changed dates across imports, plan edits and estimates. Queue the full range before commit and release the connection before invalidating the cache.

[Tesla export credits](server/tesla-rate-fallback.ts) prefer the plan covering the requested date, then a preserved original, then the latest real Tesla tariff. The history guide uses the last option directly.

## AI handoff files

The [handoff contract](contracts/ai-handoff.ts) defines the accepted schemas and limits.
[Export preparation](domain/tariff-ai-handoff.ts) copies editable fields into JSON. The browser,
download route and export script share the [Markdown renderer](presentation/ai-handoff-markdown.ts).
Keep pasted input and byte limits in the [server parser](server/parse-ai-handoff.ts). Both
the preview and locked commit use that parser through the same batch preview builder.
