# Energy imports

Import `Importer` and `planMissingWindows` from `@/lib/importer`. The [entry point](index.ts) plans work and writes site-local days. Start with the behavior below for changes within an import.

| Change | Implementation | Exercise it |
| --- | --- | --- |
| Site setup, Tesla aliases and tariff settlement | [Ensure site](ensure-site.ts) | [Initial and repeated imports](ensure-site.test.ts) |
| Convert Tesla rates into version inputs | [Tariff parser](tariff-parser.ts) shared with [stored backfill](stored-tariff-backfill.ts) | [Parser](tariff-parser.test.ts) and [backfill](stored-tariff-backfill.test.ts) |
| Decide which days to request | [Coverage reads](missing-windows.ts) and [window rules](import-planner.ts) | [Planner](import-planner.test.ts) and [stored coverage](compact-history.test.ts) |
| Fetch energy and charge readings | [Site-day ranges](history-range.ts) and [sample attribution](energy-transformer.ts) | [Range](history-range.test.ts) and [transformer](energy-transformer.test.ts) |
| Coordinate site leases, time budgets, throttles and partial progress | [Import run](import-run.ts) | [Orchestration](importer.test.ts) |
| Retry, skip or persist day records | [Importer](index.ts) and [energy history](../energy-history/README.md) | [Day records](day-records.test.ts) and [orchestration](importer.test.ts) |

[Import locks](../import-lock.ts) own acquisition and bounded release. [Lease storage](../import-lease.ts) captures the previous import timestamp atomically for callers that restore it on failure. Live polling uses separate [refresh claims](../live-refresh-store.ts).

Run `npm test -- --run src/lib/importer` from the web app. Keep the [tariff versioning rules](../../../../../DesignDecisions.md#2-append-only-tariff-versioning) when changing either import path.
