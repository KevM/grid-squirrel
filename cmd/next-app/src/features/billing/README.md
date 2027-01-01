# Billing

Billing owns cycle dates, energy pricing, current bill reads and shared usage controls. The site page checks access, starts preview warmup and supplies navigation, member lookup and background scheduling.

## Where to change behavior

| Question | Entry point |
| --- | --- |
| Which dates belong to a cycle? | [Cycle boundaries](domain/billing-cycle.ts) |
| How are day summaries and raw readings combined? | [Usage buckets](domain/usage-buckets.ts) resolves stored schedule IDs, falls back to midday for untagged days and prices each rate bucket. |
| How are imports and exports priced? | [Canonical pricing](domain/bill-pricing.ts) updates the supplied usage rows. [History](domain/bill-outlook-history.ts) prices cumulative windows independently. |
| What does a mobile or planning caller read? | [Current billing](server/current-billing-service.ts) coordinates site, energy and tariff reads. [Revision checks](server/mobile-bill-revision.ts) support unchanged responses. The [mobile API contract](../../lib/mobile-dashboard-contract.ts) stays shared. |
| Where do MCP setup notices come from? | [Billing setup](domain/billing-setup.ts) uses the same site configuration for [home listings](../../lib/mcp/tools.ts) and [bill tools](../../lib/mcp/billing-tools.ts). |
| What happens if rate attribution is incomplete? | [Availability](server/billing-availability.ts) handles missing attribution separately from other errors. Live readings can still show today's usage. |
| What loads on the Bill tab? | [Tab loader](../estimated-bill/server/load-bill-tab.ts) uses the usage already loaded by the site service. [Preview pricing](server/bill-pricing-wasm.ts) follows the [experiment rules](../../../README.md#bill-summary-wasm-preview-experiment). |
| What can the browser import? | [View types](contracts.ts), [presentation helpers](../estimated-bill/presentation/bill-outlook-presentation.ts), [chart data](../estimated-bill/presentation/outlook-lanes.ts) and [components](components). The chart remains lazy-loaded. |

[Mobile summary](domain/mobile-bill-summary.ts) projects the resolved schedule into bill and load timing responses. Preserve the original schedule name for netting. An unnamed period uses `Unknown` for billing and `Standard` for display.

## Forecast reads

The [Estimated Bill loader](../estimated-bill/README.md) and [outlook service](server/bill-outlook-service.ts) use [one eligibility rule](domain/can-project-bill.ts). Only a complete history with points, a tariff timeline and usable attribution warrants starting the household-pattern read for the outlook. The tab shares that promise and the weather read with EV planning. The calendar forecast is optional and stays separate from the projected total.

[Smart Shift](../smart-shift/README.md) and [EV calendar](../ev-calendar/README.md) use current billing independently of the tab. The tab loader is for page composition. Calling it from a planner would start another EV forecast.

## Verification

Run `npm test -- --run src/features/billing src/features/estimated-bill 'src/app/site/[id]/page.test.ts' 'src/app/api/site/[id]/bill-summary'` from the web app. The [pricing fixture test](test-support/bill-pricing-fixtures.test.ts) compares all ten checked-in Swift fixtures with the web engine. Run `bash scripts/test-mobile-route-egress.sh` for cold, warm and unchanged bill requests against isolated PostgreSQL.

[Bill navigation](presentation/bill-navigation.ts) supplies the dashboard and Usage with the same site-local links, inclusive labels and currency fallback. Find the previous cycle from the instant before the current start so a short February cannot skip January.

[Site billing](server/load-site-billing.ts) resolves the selected cycle after site authorization and recovery. All tabs use its date window. Only Estimated Bill reads the revision, usage and active tariff. Keep the revision before usage so an intervening write still triggers a refresh.

After the site page checks the history revision, [usage history](server/usage-history.ts) reads history alongside historical tariff names and schedules. It splits stored days from current samples at site midnight and prices each window independently. The [outlook builder](domain/build-bill-outlook.ts) converts coverage and usage into daily points for production and pricing fixtures.

Smart Shift shares [current billing](server/current-billing-service.ts) with the EV forecast. Planning reads cycle usage alongside the forward rate schedule. Conditional mobile reads still validate revisions first. Both usage and outlook load historical tariff names alongside their history reads.

[Current bill snapshots](domain/current-bill-snapshot.ts) translate a completed read into the public summary and the last sample available to planning. The outlook boundary is exclusive. Cap the sample at the latest timestamp read from storage so concurrent imports cannot advance a response beyond its usage. Keep revision validation and storage reads in the service.
