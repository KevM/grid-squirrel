---
name: perf
description: "Use for /perf, $perf, or requests to diagnose Grid Squirrel web latency, compare production deployments, investigate Swift WASM startup or verify a performance PR using Vercel and Axiom. For native iOS profiling use the appropriate iOS tools."
---

# Grid Squirrel web performance

Start read-only. A measurement request alone does not authorize edits, traffic generation, deployments or merges. Follow the repository guides for any requested changes.

## Choose the question

- `/perf` — identify the slowest user-visible waits on the live deployment. Start with a breakdown by tab and request volume.
- `/perf smart-shift` — trace one feature from the page loader to the slowest dependency. Use the requested feature in place of Smart Shift.
- `/perf compare` — compare the live production deployment with the previous production deployment or the versions named by the user.
- `/perf verify 1152 1154` — resolve the requested PRs to their landed commits. Compare the last deployment before either change with the first containing both. Include intermediate deployments if available. Attribute only the combined effect if they shipped together.

## Establish what actually ran

1. Check Vercel for the project serving gridsquirrel.app, the active production alias, deployment time and source SHA. Check previous promotions and rollbacks. A merged PR or a ready preview alone tells you nothing about production exposure.
2. Fetch the target branch. For squash merges use the landed SHA from the PR, then verify inclusion with `git merge-base --is-ancestor <landed> <deployed>`. Inspect intervening changes and reverts. Confirm the full commit in Axiom. If the deployment or telemetry is missing, state exactly what evidence is missing.
3. Use [production queries and field definitions](references/telemetry.md). Match route, tab, workload, region when available, and initialization state. Record UTC windows, sample counts and errors. Keep authenticated data private. Never paste raw logs, personal identifiers, calendar contents or credentials into a PR.
4. With sparse traffic report individual times or ranges. Avoid tail claims from a handful of requests. If necessary, ask for a normal signed-in visit to the relevant tab and check for a new event. A reload cannot guarantee a fresh server instance.

## Trace the wait

Draw the dependency order from the deployed code. Separate browser navigation and paint, server page work, data reads, module startup and planning. Use browser measurements for user-visible render claims. A page timer alone only measures its instrumented server scope.

Look for sequential awaits, shared promises and work scheduled after the response. Timers can include the same wait. For example, when Smart Shift and EV start together and take 1,060 and 1,380 ms, speeding up EV alone can save at most about 320 ms at that join. Verify start offsets and other blockers before estimating page savings. Never add overlapping stage medians.

If a slow stage contains several parallel reads, measure each before assigning blame. For authorized instrumentation use the existing page metrics, omit skipped stages, log durations only, and test timing presence and operation order without wall-clock thresholds.

## When asked to optimize

- Check current main and pending PRs for changes to callers, data contracts and shared code. Prefer independently measurable changes. Avoid redundant rebases for unrelated advances.
- Remove unused work, reuse request-scoped inputs, overlap independent reads, then consider batching queries or deferring nonessential work. Check pool pressure, rows transferred and fallback behavior. Observe early promise failures immediately.
- Preserve ordering and privacy. Meter history can overlap trip reconciliation. Battery snapshots must reflect finished trips. Household demand may include other members' feeds while settings and diagnostics stay viewer-scoped. Exercise suspended owners, no feeds, no cars, timestamp ties and failed reads when relevant.
- For Swift changes compare optimized raw and Brotli bytes under identical toolchains, inspect dependency and export changes, and verify the deployed loader path. Keep existing size gates and test parity across Web and Core.
- Verify according to the app guide. For SQL changes run the applicable isolated PostgreSQL tests explicitly and check skip counts. For related PRs verify the combined behavior too.

## Report and remeasure

Lead with the answer, then give deployment evidence, sample counts, timings, limitations and the next useful action. For comparable groups show absolute and percentage changes against the baseline. Separate measured results from hypotheses and estimates. After deployment repeat the same queries, check errors, fallback frequency and other tabs, and identify the new limiting stage. If the data is inconclusive, say so.
