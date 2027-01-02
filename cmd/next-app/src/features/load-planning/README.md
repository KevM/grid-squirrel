# Load planning

Use `domain/load-timing.ts` for Live and TRMNL. A single schedule lookup feeds the cycle projection in `domain/cycle-periods.ts`. Observed periods drive the cards and cheaper-period comparison. Pricing also includes unobserved periods from the current season so the widget can compare future options.

- `domain/next-cheaper-period.ts` walks the schedule once for both the 48-hour price comparison and seven-day start labels. The walk stops at a change of rate plan.
- `domain/load-planning-days.ts` aligns history for both household demand and grid profiles. The caller supplies readings and the site time zone.
- `domain/load-affordance.ts` prices a load against the available export balance. Profile headroom changes the verdict only.
- `presentation/run-load-view.ts` builds tile labels for `components/RunLoadNowWidget.tsx`. Keep display decisions out of pricing.
- The shared schedule, energy repository and marginal cost calculation stay in `src/lib`.

## Shared planner inputs

[Planner timing](domain/planner-timing.ts) converts the billing timeline to UTC seconds for Smart Shift and EV charging. Each caller decides how to handle a missing bill or timeline.

Smart Shift and EV calendar both use [job validation and charge edits](domain/jobs.ts), [driving settings and energy](domain/driving-settings.ts), [efficiency conversions](domain/efficiency-units.ts), [planning contracts](contracts.ts) and [currency formatting](presentation/currency.ts). Keep these independent of either tab. [The job catalog](domain/job-catalog.ts) builds editor templates and starter profiles only for consumers that need them. The DTO names match the existing Smart Shift wire format.

The [job repository](server/jobs-repo.ts) serializes list edits per site. [Initialization](server/job-initialization.ts) coordinates starter jobs with explicit creation and leaves seeded reads lock-free. [Job edits](server/job-edits.ts) maintain car defaults while creating or updating jobs. [Job list edits](server/job-list.ts) assign positions in one batch and maintain the selected job and last EV. [Job storage](server/job-storage.ts) shares row mapping and inserts across starter jobs, creation and duplication. [Input preparation](server/job-input.ts) validates edits and uses the [Wasm adapter](server/wasm.ts) for car estimates. The adapter also exposes the recommendation engine. Smart Shift owns recommendation orchestration and browser selection. EV calendar owns trip scheduling and invalidation after job edits.

## Household patterns

[Household pattern rules](domain/household-pattern.ts) join grid and home samples by local minute and convert a timestamped result into the planning input. Smart Shift, EV timeline and Bill Outlook use the same conversion. Bill Outlook supplies a fallback time for invalid timestamps.

The [loader](server/household-pattern-service.ts) reads one 28-day window for both calculations. [Local caching](server/household-pattern-cache.ts) keeps only available results. [Closed-day writes](../../lib/energy-history/closed-day-cache.ts) invalidate the local entry and the cross-instance tag.
