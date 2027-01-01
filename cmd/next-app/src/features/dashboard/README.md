# Dashboard

The site route authorizes the request and selects the active view. [SiteTabs](components/SiteTabs.tsx) handles browser navigation. [SiteTabPanels](components/SiteTabPanels.tsx) keeps inactive panels out of the initial download.

[Setup](components/SiteSetup.tsx) collects the billing day and optional location. [Notice dismissal](use-notice-dismissal.ts) keeps temporary requests in session storage and final outcomes and returning setup notices in local storage. Settings continues to show home admin requests after dismissal.

[Tab definitions](domain/site-tabs.ts) are shared with server rendering. [Tab preferences](tab-preference.ts) handle the browser cookie and legacy local storage. [Setup completion](complete-site-setup.ts) saves billing and any pending Solar location before restarting history.

[Dashboard context](server/load-dashboard-context.ts) runs after authorization, setup checks and site billing. It overlaps the active Estimated Bill or Smart Shift loader. It counts the visit, resolves connection status, and loads the selected Settings section and notices in parallel. An unknown connection permits saved readings without offering a reconnect action. The page supplies a lazy member lookup shared with tab loaders.

For slow renders, see [site page timings](../../../../../docs/operations/observability.md#site-page-timings) for the stages recorded on `page.completed`.
