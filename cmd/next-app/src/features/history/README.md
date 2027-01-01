# History

[DataSyncer](components/DataSyncer.tsx) coordinates the page with the shared [site store](../site-state/README.md). Refresh today first so a past-day fill does not compete for the same site import lease.

- [Day ranges](domain/day-ranges.ts) prioritizes the viewed date and splits past days into requests of at most 92 days.
- [Day fill](day-fill-client.ts) sends one request and identifies changes to stored days.
- [Sync](data-sync-client.ts) coordinates retries, the full-history gate and change notifications. A refused range can still contain free days.

Keep chart reads separate from fills. The stored-day API and [full history access rules](../../lib/full-history/README.md) remain authoritative.

The [History tab](components/HistoryTab.tsx) loads lazily. [Chart projection](domain/history-chart.ts) converts five-minute samples once for both display modes. Site mode uses stored totals. Browser mode clips neighbouring records to the selected local day and totals only those samples.

[Chart reads](use-history-chart.ts) share one lifecycle for navigation, sync notifications and live refresh. Only the latest request can update the selected chart.
