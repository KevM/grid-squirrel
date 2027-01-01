# Grid Squirrel production telemetry

Run these APL queries with Axiom queryDataset on the pwusage dataset. Set explicit startTime and endTime for every call. Start with now-12h through now. For historical comparisons replace the relative predicate in the first query with the same absolute UTC bounds as the tool window. Allow a margin around request boundaries so initialization and completion can both be seen. Filter by full commit for the actual comparison. Keep the unfiltered discovery pass to catch unexpected promotions.

## Server page times by deployment

```apl
['pwusage']
| where environment == 'production' and route == '/site/[id]'
| where _time > ago(12h)
| where event in ('page.completed', 'bill-pricing.wasm.initialized') and isnotempty(requestId)
| summarize pageMs=maxif(durationMs, event == 'page.completed'), tab=take_anyif(data.tab, event == 'page.completed'), inits=countif(event == 'bill-pricing.wasm.initialized') by commit, requestId
| where isnotnull(pageMs)
| summarize samples=count(), medianMs=percentile(pageMs,50), p95Ms=percentile(pageMs,95) by commit, tabName=tostring(tab), initObserved=inits > 0
| order by samples desc
```

The request ID joins events internally without returning IDs. Exclude blank tabs from named-tab comparisons. Check sample counts before reporting percentiles. For small groups use individual observations from the next query. Count page.failed and page.redirected separately by commit over the same window to detect changes in which requests complete.

```apl
['pwusage']
| where environment == 'production' and route == '/site/[id]'
| where event in ('page.completed', 'page.failed', 'page.redirected')
| summarize requests=count() by commit, event
```

An initialization event identifies the request that recorded WASM startup. A false flag can mean a warm instance, another request initializing concurrently, missing telemetry or a path that never used WASM. Function cold starts and browser cache misses require separate evidence.

## Smart Shift and EV

```apl
['pwusage']
| where environment == 'production' and route == '/site/[id]'
| where event == 'page.completed' and data.tab == 'smart-shift'
| project _time, commit, durationMs, data.tabMs, data.currentBillingMs, data.smartShiftMs, data.evForecastMs, data.ev.subscriptionsMs, data.ev.jobsMs, data.ev.pruneMs, data.ev.energyMs, data.ev.vehicleMs, data.ev.planMs
| order by _time desc
| take 20
```

Change the tab to bill, history or settings and select the relevant fields. Consult the deployed version of these paths under cmd/next-app/src.

- lib/observability.ts defines PageStage and EvStage. durationMs measures the observed page callback. data.tabMs measures tab work. Missing stages can mean skipped work or older instrumentation. Zero can mean a rounded or already resolved wait.
- features/smart-shift/server/load-smart-shift-tab.ts starts billing, jobs, household pattern and solar inputs once. data.smartShiftMs and data.evForecastMs run concurrently. EV can include a wait for membership.
- features/ev-calendar/server/ev-calendar-forecast-service.ts records data.ev.*. subscriptionsMs includes viewer lookup after #1152. Earlier versions also recorded viewerMs. energyMs measures meter history after #1149 and overlaps calendar work. vehicleMs may still include the remaining energy wait. After #1154 battery state uses one statement. planMs measures the planning section. Compare total evForecastMs across timer changes.
- For Estimated Bill inspect data.billPricingMs, data.billOutlookMs, data.usageMs and data.projectionScheduleMs where present. For API requests use request.completed and the actual route template instead of page.completed.

## WASM startup

```apl
['pwusage']
| where environment == 'production' and route == '/site/[id]'
| where event == 'bill-pricing.wasm.initialized' or event == 'bill-pricing.wasm.bundle-fallback'
| project _time, commit, event, data.source, data.bytes, data.readMs, data.compileMs, data.instantiateMs, data.stage
| order by _time desc
| take 20
```

Inspect lib/pwusage-core-wasm.ts for the deployed load strategy. The historical bill-pricing event name also covers shared Core initialization. Read, compile and instantiation are separate costs. A bundle fallback warrants checking packaging and network fetches. Count fallbacks separately from successful initializations.

For size checks use cmd/next-app/scripts/stage-core-wasm.mjs and check-core-wasm-traces.mjs. Measure wasm/pwusage-core.wasm and its staged .br file from the same optimized build. Check that staging used a real artifact. A local build without Swift output cannot establish a size delta.
