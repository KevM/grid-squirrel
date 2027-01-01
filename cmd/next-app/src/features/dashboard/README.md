# Dashboard

The site route authorizes the request and selects the active view. [SiteTabs](components/SiteTabs.tsx) handles browser navigation. [SiteTabPanels](components/SiteTabPanels.tsx) keeps inactive panels out of the initial download.

[Setup](components/SiteSetup.tsx) collects the billing day and optional location. [Notice dismissal](use-notice-dismissal.ts) keeps temporary requests in session storage and final outcomes and returning setup notices in local storage. Settings continues to show home admin requests after dismissal.
