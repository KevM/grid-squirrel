# Settings

[Site preference actions](actions/site-preferences.ts) validate input and verify site access before writing, then revalidate the affected pages. These server actions are also used by site setup.

The timezone and diagram controls share [display preference saves](use-display-preference.ts). The [billing day form](components/BillingStartDayForm.tsx) keeps a draft until explicit submission. [Connections](../connections/README.md) owns app grants and session revocation.
