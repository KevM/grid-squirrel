# Site state

The [layout loader](server/load-site-store-initial.ts) checks site access and reads stored data. Live shares the same request. [SiteStoreProvider](components/use-site-store.tsx) hydrates the browser registry as the result streams in. See [the design decision](../../../../../DesignDecisions.md#web-sitestore-a-module-registry-streamed-hydration-and-cached-power) for why the registry lives outside the layout.

Use [SiteStore](site-store.ts) for shared requests, polling and stale-response handling. The global header, Live, DataSyncer and Smart Shift all use the same store for a site. Keep view-specific rendering in the caller.

[Header types](contracts/live-header.ts) are independent of the power HTTP client. The header hook memoizes [derived values](domain/derive.ts) by input and minute. Exercise the actual subscription in the hook tests and use the store tests for request behavior.
