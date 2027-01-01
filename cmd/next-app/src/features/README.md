# Web feature ownership

Start with the behavior you want to change. A feature owns the rules, data access, presentation and UI for that behavior. [Smart Shift](smart-shift/README.md) is the first example. Existing modules can stay in place until there is a reason to move them.

| Change | Start here |
| --- | --- |
| URL, authorization, cookies, request validation or HTTP status | [Pages and route handlers](../app) |
| Site tabs, setup and home notices | [Dashboard](dashboard/README.md) |
| Public uptime and administrator diagnostics | [Health](health/README.md) |
| Global navigation, news and live readings | [Header](header/README.md) |
| Shared site hydration, polling and header readings | [Site state](site-state/README.md) |
| Live dashboard, today’s charts and period cards | [Live](live/README.md) |
| Reserve holds, restoration and Live Activities | [Battery Saver](battery-saver/README.md) |
| Saved jobs, driving efficiency, load timing, cycle surplus and cost to run a job | [Load planning](load-planning/README.md) |
| Site preferences, display modes and billing day | [Settings](settings/README.md) |
| Fleet endpoints, retry limits and credential rotation | [Tesla client](../lib/tesla-client.ts), [transport](../lib/tesla-fleet-transport.ts), [calendar responses](../lib/tesla-calendar-history.ts) and [request tests](../lib/tesla-client.test.ts) |
| Tesla site access, failover and removal | [Product reconciliation](../lib/site-membership-service.ts), [membership writes](../lib/site-membership-lifecycle.ts), [expiry rule](../lib/site-membership-expiry.ts) and [PostgreSQL tests](../lib/site-membership-postgres.test.ts) |
| Authorized homes, vehicles and live product cards | [Products](products/README.md) |
| Connected apps, integration tokens and session revocation | [Connections](connections/README.md) |
| Account removal, shared-home retention and reserve restoration | [Account deletion](account-deletion/README.md) |
| Rate plan editing, history, selection and sync previews | [Rate plans](rate-plans/README.md) |
| Panel layout, forecasts, health, savings and payback | [Solar](solar/README.md) |
| Cycle dates, pricing and current bills | [Billing](billing/README.md) |
| Estimated Bill tab, projection charts and planned charging callout | [Estimated Bill](estimated-bill/README.md) |
| Job editing, timing recommendations and the Smart Shift tab | [Smart Shift](smart-shift/README.md) |
| Calendar sync, trip privacy and vehicle charging forecasts | [EV calendar](ev-calendar/README.md) |
| TRMNL screens, charts and preview markup | [TRMNL](trmnl/README.md) |
| History chart and past-day fills | [History](history/README.md) |
| Site import, missing-day planning and Tesla history reads | [Importer](../lib/importer/README.md) |
| Day records, sample encoding and tariff attribution | [Energy history](../lib/energy-history/README.md) |
| History access, opt-in and activity | [Full history](full-history/README.md) |
| Publishing, news metadata and Discord notifications | [Announcements](announcements/README.md) |
| Archive objects, backfill and rollups | [History archive](../lib/history-archive/README.md) |
| Tesla sign-in, account matching and site discovery | [OAuth callback guide](../../../../Authentication.md#2-oauth-callback-processing) |
| Sign-in challenges and account lifecycle | [Accounts](../lib/accounts/README.md) |
| Shared interactive controls and styling | [UI](../components/ui) and the [style guide](../app/styleguide/page.tsx) |

## Dependency rules

- Pages establish access and pass request data to feature loaders. Route handlers translate between HTTP and feature operations. Keep the feature independent of route files.
- Server services coordinate reads, writes and external calls. Keep SQL in repositories and keep transactions under one owner. A loader may share work across services for one request.
- Domain code owns decisions. Pass it values so a rule can be tested without a database, provider or request. Presentation code converts results into labels and display data.
- Components own interaction and rendering. Import browser-safe code directly and use type-only imports for contracts. Avoid an index that re-exports both client and server modules.
- Use another feature's documented entry points. Keep shared infrastructure, generated artifacts and provider clients with their existing owners. Move a helper into shared code when multiple callers need the same behavior.

### Automatic checks

The [ESLint configuration](../../eslint.config.mjs) checks static imports and re-exports in every feature. Production modules cannot import from `app`. Feature roots, components, presentation, contracts and domain modules also exclude server code, Node built-ins, database access and the server-side `planning` folder. Domain and contract modules cannot import UI or presentation. Integration tests may exercise both sides of a boundary.

Use `npm test -- --run scripts/feature-imports.test.ts` to check these rules against example modules. The [cycle test](../../scripts/import-cycles.test.ts) follows relative and `@/` static imports and re-exports across production TypeScript files in `src`. It prints the path back to the importing module. Use explicit `import type` or `export type` for type-only dependencies. Lazy imports and CommonJS calls are outside this check.

The same test also checks direct runtime imports between feature folders. Different files can form a feature cycle even when every file is individually acyclic. The failure lists a real import for each step. Paths through shared libraries are covered by the file check only.

Keep composition above both inputs. For example, Estimated Bill combines Billing and EV calendar. EV calendar reads Billing directly, and both Smart Shift and EV calendar use Load Planning for shared job data.

When a cycle appears, look for a helper or contract that both modules can import directly. For example, the history store and the tariff queue share [day SQL](../lib/energy-history/day-sql.ts). Run `npm test -- --run scripts/import-cycles.test.ts` to verify the fix.

## Moving the next feature

1. Trace a page and an API request. Identify the owner of each decision, the consumers of each type and which reads can run in parallel.
2. Record existing behavior with tests at the entry points, including failure paths, request counts and authorization. Check scripts, dynamic imports, mocks, generated files and CI paths.
3. Move the implementation with its tests. Use only the directories the feature needs. Extract orchestration separately from changes to business rules.
4. Document what callers may import and what remains shared. Add a narrow lint rule for a boundary that is easy to cross accidentally.
5. Run the [web verification sequence](../../AGENTS.md#verification-before-finishing). Check that the original entry points and their tests still exercise the moved code.
