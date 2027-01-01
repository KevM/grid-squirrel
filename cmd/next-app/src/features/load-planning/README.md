# Load planning

Use `domain/load-timing.ts` for Live and TRMNL. A single schedule lookup feeds the cycle projection in `domain/cycle-periods.ts`. Observed periods drive the cards and cheaper-period comparison. Pricing also includes unobserved periods from the current season so the widget can compare future options.

- `domain/next-cheaper-period.ts` walks the schedule once for both the 48-hour price comparison and seven-day start labels. The walk stops at a change of rate plan.
- `domain/load-planning-days.ts` aligns history for both household demand and grid profiles. The caller supplies readings and the site time zone.
- `domain/load-affordance.ts` prices a load against the available export balance. Profile headroom changes the verdict only.
- `presentation/run-load-view.ts` builds tile labels for `components/RunLoadNowWidget.tsx`. Keep display decisions out of pricing.
- The shared schedule, energy repository and marginal cost calculation stay in `src/lib`.
