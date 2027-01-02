# Site state

The [layout loader](server/load-site-store-initial.ts) checks site access and reads stored data. Live shares the same request. [SiteStoreProvider](components/use-site-store.tsx) hydrates the browser registry as the result streams in. See [the design decision](../../../../../DesignDecisions.md#web-sitestore-a-module-registry-streamed-hydration-and-cached-power) for why the registry lives outside the layout.

[Snapshot contracts](contracts/site-snapshot.ts) describe streamed and browser data. [Merge rules](domain/merge-snapshot.ts) reconcile day revisions, midnight rollover and bill timestamps for renders and polls.

Use [SiteStore](site-store.ts) for shared requests, polling and stale-response handling. The global header, Live, DataSyncer and Smart Shift all use the same store for a site. Keep view-specific rendering in the caller.

[Header types](contracts/live-header.ts) are independent of the power HTTP client. The header hook memoizes [derived values](domain/derive.ts) by input and minute. Exercise the actual subscription in the hook tests and use the store tests for request behavior.

[Refresh policy](domain/refresh-policy.ts) owns polling intervals and bill freshness. Capture the site day, active period and today’s revision together when a request starts. On success, keep that snapshot so a change during the request still triggers a subsequent refresh. The store owns visibility listeners, subscribers and in-flight requests.

Use [SiteStore.refreshToday](site-store.ts) for the current day so callers share the same in-flight request and revision. The [HTTP client](today-refresh-client.ts) uses the mobile history status contract. [History events](history-events.ts) notify subscribers for one site after a write. Each view decides which changed days matter.

[Day energy](domain/day-energy.ts) converts complete slots and off-grid samples into chronological rows. Live uses these rows for its chart, totals, period breakdown and fallback power.
