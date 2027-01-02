# Live dashboard

The [page](../../app/site/%5Bid%5D/live/page.tsx) checks access and supplies the request scheduler. [loadLiveDetail](server/load-live-detail.ts) shares the layout’s store read, starts billing, battery and cached forecast reads together and asks for a fallback reading only when both recent days are absent.

[LiveDetailClient](components/LiveDetailClient.tsx) subscribes to the shared site store. [Live detail presentation](presentation/live-detail-view.ts) selects the reading and derives totals, period rows and flow diagrams. Keep polling and cache ownership outside the view.

Run the feature tests with the Live page tests to cover both the initial render and subsequent store updates.

[Today’s power plot](../../lib/today-power-plot.ts) shares five-minute conversion, chart scales and SVG path generation with TRMNL. Live includes the grid and keeps its own axis limits and coordinate precision.

[Day energy](../site-state/domain/day-energy.ts) converts the stored day once. After midnight its last reading can still supply fallback power while the chart and totals wait for the new site day.
