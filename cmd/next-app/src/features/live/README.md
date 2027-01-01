# Live dashboard

The [page](../../app/site/%5Bid%5D/live/page.tsx) checks access and supplies the request scheduler. [loadLiveDetail](server/load-live-detail.ts) shares the layout’s store read, starts billing, battery and cached forecast reads together and asks for a fallback reading only when both recent days are absent.

[LiveDetailClient](components/LiveDetailClient.tsx) subscribes to the shared site store. [Live detail presentation](presentation/live-detail-view.ts) selects the reading and derives totals, period rows and flow diagrams. Keep polling and cache ownership outside the view.

Run the feature tests with the Live page tests to cover both the initial render and subsequent store updates.
