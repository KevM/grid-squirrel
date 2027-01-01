# History

[DataSyncer](components/DataSyncer.tsx) coordinates the page with the shared [site store](../site-state/README.md). Refresh today first so a past-day fill does not compete for the same site import lease.

- [Day ranges](domain/day-ranges.ts) prioritizes the viewed date and splits past days into requests of at most 92 days.
- [Day fill](day-fill-client.ts) sends one request and identifies changes to stored days.
- [Sync](data-sync-client.ts) coordinates retries, the full-history gate and change notifications. A refused range can still contain free days.

Keep chart reads separate from fills. The stored-day API and [full history access rules](../full-history/README.md) remain authoritative.

The [History tab](components/HistoryTab.tsx) loads lazily. [Chart projection](domain/history-chart.ts) converts five-minute samples once for both display modes. Site mode uses stored totals. Browser mode clips neighbouring records to the selected local day and totals only those samples.

[Chart reads](use-history-chart.ts) share one lifecycle for navigation, sync notifications and live refresh. Only the latest request can update the selected chart.

## Power chart

[Chart data](domain/power-chart.ts) uses the left-to-right mode of [shared battery smoothing](../../lib/soc-chart.ts) and shares one local clock for hourly ticks, hover labels and battery checkpoints. Only the [compact battery view](components/BatteryCheckpoints.tsx) builds checkpoints. The [chart](components/NILMChart.tsx) and [labels](components/HistoryChartLabels.tsx) use the same series definitions. Read watts by field name because the first visible trace changes when a series is hidden.

## Day API

[Page planning](domain/day-page.ts) uses site-local calendar dates. A full read pages by calendar
window. Incremental sync pages by stored rows, skips the backfill boundary query and never caches
a response. [Stored reads](server/read-day-page.ts) check version metadata before loading payloads
and suppress cache headers if a concurrent write changed the rows.

[Past-day fills](server/fill-day-page.ts) share the client chunk limit. They apply the access gate
before Tesla imports and report changed days and the optional period revision even on throttling.
The routes own authorization, HTTP status, retry headers and response byte counts.
