# PWUsageBilling

Billing cycles, tariff matching, energy flow days and net pricing share the site's
[calendar](../PWUsageCalendar/README.md) across Linux, Apple and the web Wasm bridge.
[Core](../PWUsageCore/BillPricing/README.md) owns the editor, cache, fingerprints and bill outlook.
The web app also builds BillingAnchor separately for synchronous calendar calculations.

[Portable tests](../../Tests/PWUsageBillingTests/) cover pricing, rate selection and cycle boundaries.
Server fixtures and device time zone integration stay in Core.
