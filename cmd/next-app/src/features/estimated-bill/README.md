# Estimated Bill

The [site page](../../app/site/%5Bid%5D/page.tsx) checks access and calls [loadBillTab](server/load-bill-tab.ts). The loader combines [billing](../billing/README.md) with optional [EV planning](../ev-calendar/README.md). It shares household and weather reads across both projections. For a matching current cycle the EV planner reuses the original usage rows and observation time. It still loads its own forward tariff schedule, and homes without calendars skip that read. Planned charging stays separate from the estimated bill.

[EstimatedBillView](components/EstimatedBillView.tsx) renders the outlook, savings and charging callout. [Presentation](presentation) owns labels and chart data. The chart loads lazily. Usage and Estimated Bill share the summary and date controls in Billing.

Keep this dependency one-way. A planner that needs the current bill reads Billing directly. Calling the tab loader would start another forecast. Run the feature tests and the site page tests together when changing which reads are shared.

[Outlook lanes](presentation/outlook-lanes.ts) indexes recorded and projected points by time and rate period. Each chart shares the timeline. A selected point supplies both the marker and summary, while the default summary uses current totals.
