# Load planning

Use `domain/load-timing.ts` for Live and TRMNL. A single schedule lookup feeds the cycle projection in `domain/cycle-periods.ts`. Observed periods drive the cards and cheaper-period comparison. Pricing also includes unobserved periods from the current season so the widget can compare future options.

- `domain/next-cheaper-period.ts` walks the schedule once for both the 48-hour price comparison and seven-day start labels. The walk stops at a change of rate plan.
- `domain/load-planning-days.ts` aligns history for both household demand and grid profiles. The caller supplies readings and the site time zone.
- `domain/load-affordance.ts` prices a load against the available export balance. Profile headroom changes the verdict only.
- `presentation/run-load-view.ts` builds tile labels for `components/RunLoadNowWidget.tsx`. Keep display decisions out of pricing.
- The shared schedule, energy repository and marginal cost calculation stay in `src/lib`.

## Shared planner inputs

Smart Shift and EV calendar both use [job rules](domain/jobs.ts), [efficiency conversions](domain/efficiency-units.ts), [planning contracts](contracts.ts) and [currency formatting](presentation/currency.ts). Keep these independent of either tab. The DTO names match the existing Smart Shift wire format.

The [job repository](server/jobs-repo.ts) seeds and persists jobs and uses the [Wasm adapter](server/wasm.ts) for car estimates. The adapter also exposes the recommendation engine. Smart Shift owns recommendation orchestration and browser selection. EV calendar owns trip scheduling and invalidation after job edits.
