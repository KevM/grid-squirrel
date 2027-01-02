# Energy history

This is the production day-record store. A day is keyed by site and site-local midnight.

- [Archive lifecycle](../energy-history/archive-lifecycle.ts) coordinates uploads with account deletion, attaches pointers under the day writer lock and queues cleanup. [History reads](../energy-history/history-reads.ts) load the month before packing.
- [Day fetch](compact-day-fetch.ts) prepares Tesla samples. [Day attribution](day-attribution.ts) assigns the tariff timeline and classifies coverage. [Tariff attribution](tariff-attribution.ts) builds the same timeline for archive writes and recalculation scans.
- [Compact energy](compact-energy.ts) encodes and decodes samples. [Day metadata](compact-day-metadata.ts) and [latest metadata](compact-latest-metadata.ts) support reads that can skip the payload.
- [Latest sample](latest-sample.ts) selects the same candidate days for power and freshness, verifies their projections and requests detail for historical cutoffs or missing archived projections.
- [Day SQL](day-sql.ts) defines the shared sample, metadata and attribution expressions. [Closed-day cache](closed-day-cache.ts) owns tags and invalidation after writes. Callers can use both without loading the store.
- [Scalar reads](scalar-snapshot.ts) verify whole-day totals and select partial days inside the snapshot transaction. [Day summaries](day-summaries.ts) group rollups by revision for both full and partial days.
- [Reader contract](history-reader.ts) defines stored samples, coverage and optional current-day snapshots consumed by [billing](../../features/billing/server/usage-history.ts).
- [CompactHistoryStore](compact-history-store.ts) persists records and summaries. [Tariff date reads](../../features/rate-plans/server/tariff-date-reads.ts) resolve each day on the transaction client. It inherits [history reads](history-reads.ts), which release snapshot transactions before fetching archive objects. [Archive detail](archive-detail.ts) keeps the payload shape and decoder shared between reads and re-attribution. [CompactHistoryReader](compact-history-reader.ts) projects measurements and billing data. Start with the [repository factory](../energy-repo-factory.ts) for ordinary energy reads.

[History archive](../history-archive/README.md) owns object storage and backfill. [Full history](../../features/full-history/README.md) owns access and opt-in. See the [day-record design](../../../../../DesignDecisions.md#day-rows-shared-timelines-no-projection-once-archived) before changing persistence.

Run `npm run test:compact -- src/lib/energy-history` from the web app for the module tests with isolated PostgreSQL.

The reader throws [IncompleteTariffAttributionError](incomplete-tariff-attribution.ts) when pricing would omit history. Billing decides which totals remain available. Rate estimates handle this condition independently.
