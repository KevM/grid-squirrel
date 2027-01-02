---
name: web-architecture
description: Assess or refactor a web codebase for feature ownership, discoverability, circular dependencies, duplicated business rules and oversized services. Use for architecture cleanup campaigns, choosing the next cohesive PR batch, or deciding whether further restructuring is worthwhile.
---

# Web architecture

Optimize for the next developer or agent making a change. Can they find the owner, understand the rule, change it once, and prove which callers are affected?

## Establish the assignment

- For an assessment, give evidence, ranked candidates and a recommendation about continuing. Keep it read-only.
- For an implementation, follow the requested scope. For an ongoing campaign, recover the last batch, base branches, checks and outstanding work before starting another. Distinguish unmerged changes from the main branch.
- Read the app's agent guide, ownership map, relevant folder READMEs and decision records. In Grid Squirrel start at `cmd/next-app/AGENTS.md` and `cmd/next-app/src/features/README.md`. Look for the smallest complete feature that can teach the migration pattern. Use one pilot before applying it broadly.

## Find the work that earns a refactor

Trace an actual change from a page, route or job through its decision, I/O and tests. Search for alternate paths such as mobile, background jobs, imports and retries. Record the current owners, the failure or maintenance cost, the intended owner and a testable outcome.

Prioritize recurring decisions that can drift, dependency cycles, services mixing independent workflows, and production behavior hidden in prototypes. Check history for files that repeatedly change together. Use size and textual duplication to locate candidates. Inspect the semantics before combining similar code.

For TypeScript, optionally run the bundled script from the repository root with a source path and one or more committed revisions. For example, from Grid Squirrel run `python3 .agents/skills/web-architecture/scripts/measure.py cmd/next-app/src BASE HEAD` with a real baseline commit. Keep the scope constant. It measures overlapping exact runs of ten normalized lines, so repeated windows can represent one block and differently written rules can be missed. Report these limits. Measure cycles with the project's dependency checks separately.

## Change one workflow at a time

- Give each decision a named owner. Keep pure rules and contracts independent of UI and storage. Let adapters translate inputs, services coordinate work, and repositories own queries and transactions. Use existing project conventions. Keep shared code local until distinct consumers need the same invariant.
- Break cycles by moving the shared decision or contract to the appropriate dependency layer. Use type-only imports for genuine type edges. Inspect both module and feature graphs. Avoid masking a cycle with a lazy import or a barrel.
- Split an oversized service along decisions that change independently. Keep related state, error handling and ordering together. Remove obsolete branches and duplicate callers in the same change. Leave a compatibility entry point only for a concrete consumer.
- Look for redundant work exposed by consolidation. For example, a session that needs site IDs can use a narrow query sharing the full membership predicate. A blocking refresh can reuse its loaded configuration while a deferred refresh needs current inputs. Preserve these distinctions and test them.
- Keep the feature map current. Explain where to change a rule, who consumes it and which dependencies are allowed. Prefer one executable boundary check over repeated prose.

## Verify and deliver

Pin behavior at the public boundary before moving it. Include negative cases and deliberately different paths. For persistence changes exercise real database races, rollback, retries and invalidation as applicable. For performance claims verify call counts, query shape or measured timings. Separate intentional behavior fixes from mechanical moves in the review notes.

Run focused tests while iterating, then the applicable full suite, architecture checks, lint, typecheck, build and integration suites. Distinguish skipped tests and pending CI from passes. In Grid Squirrel check `scripts/import-cycles.test.ts` and `scripts/feature-imports.test.ts` under the web app and select the database harness from the owning README.

When PR delivery is authorized, prefer about three substantial, independently reviewable drafts per round. Group coupled changes to reduce CI churn. Use independent branches for unrelated work and stack only real dependencies. Keep each layer buildable and test the combined result. Open drafts as each verified block is ready, report links, dependencies, risks and evidence. If asked to land a batch, confirm the exact heads, checks and review state, merge in dependency order and verify the target branch. Continue from the merged state when requested. Prior signing exceptions and merge approvals do not carry into unrelated work.

## Decide when to stop

After each round, retrace a representative future change. Name the owner, the duplicate decision or unnecessary operation removed, and any remaining cross-feature edits. Recommend steady-state maintenance when the next candidates mostly move files, add forwarding layers, or divide cohesive code to satisfy size targets. A batch can end early. Reopen broad cleanup when a concrete pain point appears again.
