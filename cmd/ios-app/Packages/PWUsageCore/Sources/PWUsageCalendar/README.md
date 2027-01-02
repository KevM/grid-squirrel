# PWUsageCalendar

This target owns site time zones, Gregorian calendar arithmetic and tariff day keys.
Billing and solar calculations use the site's local day across daylight saving changes.
Apple and Linux use Foundation time zones. The web Wasm bridge supplies time zone transitions.

[Billing](../PWUsageCore/BillPricing/README.md) owns pricing and billing cycles.
[Layout](../PWUsageSolarLayout/README.md) and [Health](../PWUsageSolarHealth/README.md)
own the solar calculations that consume these dates.

On macOS, run `../../run-core-tests.sh --debug --filter 'SiteTimeZoneTests|RatePlanDraftTests|BillOutlookTests'`
from the package root. The [portable solar suites](../../README.md#solar-tests-on-linux-and-apple)
also exercise calendar behavior on Linux.
