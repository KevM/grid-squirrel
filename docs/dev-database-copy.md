# Development data and migration checks

## Update Preview or local Dev

The labelled Preview job checks that the tested merge and current `main` have identical
migration files in both migration directories. It runs `npm run db:dev -- preview deploy`
from `main` before loading the PR checkout and deploying to Vercel. Only that database
step receives `DEV_DATABASE_URL`. A Supabase pooler URL on port 6543 uses the same
host on session port 5432. Keep the secret pointed at the same Dev project as Vercel Preview.

The command verifies the Dev marker and migration ledger, applies pending SQL in one
transaction and requires zero remaining versions before commit. It never resets data.
Changes to active cron jobs roll back for manual review. Use the manual procedure below
for those migrations, then rerun Preview. For a migration mismatch, update the branch or
merge the reviewed schema changes into main first. A failed Vercel deployment leaves
committed migrations in place, so keep changes compatible with the previous beta.

For shared Preview, run apply and reset only from a clean checkout of the latest
fetched `origin/main`. Test unmerged migrations on local Dev. A branch-only version
can block subsequent updates from main or leave beta users on an incompatible schema.
If the ledger diverges, stop and reconcile the migration history with the release
owner before retrying. Never delete ledger rows to bypass the check.

Use Node 24 with dependencies installed.
Run from `cmd/next-app`. The database must already have a migration history.
Supply only the chosen connection through a private process environment. The script
doesn't load environment files, use the generic app connection or copy production.

- **Preview** uses `DEV_DATABASE_URL` for the shared Dev Supabase direct or session endpoint
  on port 5432 with verified TLS. Confirm the Dev project first. Its existing
  `pwusage_env.environment` table must contain just the `dev` marker.
- **Local** uses `LOCAL_DATABASE_URL` on loopback with an explicit port. Use the
  normal sandbox startup for initial setup. For a dedicated local test database
  with no marker, confirm the local instance independently and run the following
  once in its SQL console. Stop if the schema already exists. Never relabel a database.

```sql
BEGIN;
CREATE SCHEMA pwusage_env;
CREATE TABLE pwusage_env.environment(name text PRIMARY KEY);
INSERT INTO pwusage_env.environment VALUES ('local');
COMMIT;
```

Both connections require an explicit user, password and database without URL options.
Scratch copies and unexpected migration histories are refused. Choose one column.

| Operation | Shared Preview | Local test database |
| --- | --- | --- |
| Inspect only | `npm run db:dev -- preview` | `npm run db:dev -- local` |
| Apply pending SQL | `npm run db:dev -- preview apply` | `npm run db:dev -- local apply` |
| Apply and erase app data | `npm run db:dev -- preview reset --erase-preview` | `npm run db:dev -- local reset --erase-local` |

Review pending SQL first. Avoid concurrent schedule edits during maintenance. Apply performs only the migrations, including any data
changes they specify. Migrations requiring provisioning placeholders need the
separate provisioning workflow. Newly scheduled or updated cron jobs are paused
for review with one exception. An already active Preview `restore-reserve-trigger`
stays active if rescheduled so Battery Saver can restore existing holds. Verify
its destination and cadence before applying such a migration. A migration that
removes or disables that active schedule rolls back. Existing unchanged jobs keep their settings. Recheck status for zero
pending versions after either write.

**Before resuming Preview traffic**, check the paused jobs reported by the command.
Review the calendar retention job promptly so cleanup continues.
If output was lost, inspect only job IDs, names, schedules and active flags in
`cron.job`. Verify the intended Dev destination and provisioning against the
reviewed migrations without printing job commands or credentials. In the confirmed
Dev SQL console, resume each approved job by its reviewed ID. For example, replace
`123` with the verified calendar job ID and match its name as a second check.

```sql
SELECT cron.alter_job(jobid, active => true)
FROM cron.job WHERE jobid = 123 AND jobname = 'calendar-retention-trigger' AND NOT active;
```

Confirm each approved job is
active and verify the next scheduled runs. Keep local callbacks disabled.

**Reset affects every account on the target.** Stop writers and jobs first.
Reset removes accounts, memberships, integrations, settings, energy history and
other app data. Reconnect Tesla afterward. It preserves the schema, migration
ledger, environment marker, Battery Saver control, emergency audit and scheduling
state. It leaves R2 objects and other external storage untouched. Any retained
archive objects still require separate handling.

Reset refuses unfamiliar tables, unresolved Battery Saver work, pending archive
cleanup or external day or year file references.
If archive references exist, use apply without reset. Complete separately authorized
archive erasure and verification before attempting a reset. Never clear pointers
to bypass this guard. A refusal rolls back the entire transaction,
including pending migrations. Resolve the underlying issue before retrying.

## Pull request verification

[Decision 11](privacy/owner-decisions.md) separates live beta, imported history and temporary migration checks. PRs now rehearse migrations in a disposable database on the runner. The required check retains its historical name, `Verify Migrations (Prod -> Dev)`, for branch protection. It never refreshes beta or copies production data. Each PR runs independently. The separate [Preview deployment step](#update-preview-or-local-dev) updates shared Dev from main only. Rerun cancelled checks on the current head. Never add migration scope to beta.

The [migration runner](../cmd/next-app/scripts/test-dev-migrations.sh) applies ordered SQL to an empty private PostgreSQL cluster and scrubs it. Inert cron and Vault stand-ins exercise scheduling SQL without network extensions or job execution. Separate synthetic fixtures cover earlier schemas and protected fields. These tests cannot establish production data compatibility, real extension behavior or preview schema readiness. Before a preview needs a new schema, verify the target schema separately. A production-derived rehearsal still requires an approved isolated target and the controls below.

These are offline safeguards. No deployed isolation, cleanup, authorization continuity or historical anonymization has been verified. All readings and derived files remain protected.

## Data boundaries

| Destination | Allowed contents | Required isolation |
| --- | --- | --- |
| Live beta | Independently created Dev account, its own Tesla authorization and ongoing readings | Separate database and storage. Neither refresh nor retirement may write here. |
| Persistent history | Approved projection under synthetic identities in a new generation | Read-only analysis. No application account lookup, sign-in, provider access, commands, mail, contact sync, pushes, webhooks or workers. |
| Migration check | Fresh approved protected snapshot with original relational keys and migration history | Disposable isolated database and object namespace. No application access, outbound network, schedulers, production grants or shared buckets. |

Never infer the beta account from email, role, provider identifier or home membership. Keep live state outside the importer entirely. Stop if the storage boundary, approval, identity mapping or deletion scope cannot be established. A copied admin gets no exception.

## Historical refresh and deletion

[The planner](../cmd/next-app/scripts/dev-copy-policy/plan.mts) takes decoded, credential-free staging records. It projects synthetic user, site and membership keys, invalid-domain email, inactive users and denied commands. It discards names, provider identifiers, calendar subscriptions, ignored places, processed trips and other unlisted fields. It requires an unambiguous owner membership. A deleted member suppresses the entire affected household, including inline and archived samples. Preserve site deletions in the external ledger even after source membership rows disappear.

[Archive objects](#archive-objects-r2) and rows are one generation. Allocate unique, never-reused generation numbers outside the target, including for failed attempts. The source revision must identify a consistent snapshot. Recheck authoritative source and deletion revisions and the previous generation under the publication lock. Call `refreshHistory` only for a complete replacement. Abort stale candidates and retire their staging artifacts. Never merge into live rows.

Treat every staged dump, row set and object prefix as temporary until the atomic swap commits. Require a current deletion ledger at publication. On success keep the published result, which transfers the rows and objects to persistent history and leaves the dump due for cleanup. On failure retain the entire staging plan for cleanup.

Use `assertReadable` on every read with the independently observed current published generation, time and current, monotonic deletion revision. On deletion, block stale reads immediately, invalidate cached downloads and rebuild from current data. Purge affected staging, temporary and superseded copies too. Record each cutover and use `reviewRetirement` with independent post-swap absence checks for the prior rows and object namespace. Keep unverified work open across failures and subsequent swaps. If historical ownership is unknowable, quarantine the generation pending full retirement.

### Archive objects (R2)

Never copy raw keys, opaque bytes, signed URLs or settled-year files into Dev. The planner reconstructs numeric load samples under generation-local keys. The old bucket-wide sweep is restricted to in-memory test fixtures. An adapter must decode and validate every referenced day, fail on missing or mismatched input, write only approved fields, regenerate summaries and year files from sanitized days, and verify counts, references and content before publication. Never sweep a shared bucket. Check all versions, partial uploads and cached or exported copies separately.

The current model covers load samples and relationships only. It lacks a production codec, full energy and tariff projections, atomic storage adapter, authoritative revision service, deletion consumer and access enforcement. Its flags describe required controls. They cannot enforce network isolation. Do not expose it as a migration fixture or a runtime dataset.

## Required CI and operations hooks

1. Keep the synthetic checks below required on every copy-policy change. Keep production access out of untrusted PR code. Require owner approval for a fresh isolated check and independently verify distinct targets, restricted access, no egress and disabled workers before export.
2. Start a durable manifest at the earliest artifact creation, in UTC. Inventory dumps, scratch rows, object versions, runner files, caches and partial attempts. Provision a single `dev` marker and exactly one `pwusage_env.copy_scope(purpose text, created_at timestamptz)` row outside the restored schema on the fresh scratch database. Use purpose `migration` and the original start time. Restrict provisioning to the trusted controller. Never reset the clock on retry. Run [the scope guard](../cmd/next-app/scripts/assert-migration-copy.sql) before any reset and inside the transaction. The marker alone cannot prove freshness, approval or physical separation.
3. Preserve the source schema, numeric migration ledger and consistent public data snapshot, including full day and summary relationships. Exclude provider credentials at acquisition. Use inert synthetic substitutes for required shapes. Exercise pending migrations **before** destructive scrubbing in quarantine so ownership backfills, constraints, nullable fields and deletion behavior are tested. Compare counts, joins and archive references before and after migrations. Include synthetic edge cases for omitted sensitive values. Do not run a migration requiring external side effects.
4. Run [the scrub](../cmd/next-app/scripts/sanitize-dev-copy.sql) on the isolated result with errors fatal. It removes authentication and support records, installations, calendar data and year manifests, clears display and connection fields, disables accounts and parks utility checks. Original keys, day pointers, operational records and other potentially identifying fields can remain. Never publish this database. Audit each schema addition and keep the history allowlist separate.
5. Enforce a maximum **168 hours from creation** for all temporary artifacts, including history staging dumps. Call `assertUsable` before use, stop work before expiry, destroy on success, cancellation or failure, and schedule an independent reaper well before the deadline. Verify absence through separate database, filesystem and object inventories. Feed per-group evidence to `reviewCleanup` only after all members are confirmed absent. Missing evidence at expiry is overdue. Late verification stays late. Escalate gaps to operations and block further use. The SQL guard checks time at invocation only. Nothing here schedules removal.
6. Before launch, the owner must inventory existing shared copies, old local exports, database clones, CI artifacts, day and year objects, and failed generations. Record scope, creation, responsible operator and deletion evidence without customer data. Quarantine unknowns, reconcile deletions and independently verify retirement. Confirm beta can continue ingesting under its own authorization across a refresh, and verify copied records cannot trigger commands or contact. These live checks and cleanup remain outstanding.

## Application connections

Keep separate Vercel entries for `DATABASE_URL` and `NEXT_PUBLIC_APP_URL` in each environment. Development points to local Supabase on port 54322 and the app on localhost port 5173. Preview uses the marked Dev database and beta origin. A default environment pull should never import the production database. Check the destination before replacing local overrides.

Both application pools verify [the Dev marker](#the-dev-marker) on each new remote connection outside production, before lending it to a caller. Preview always checks, even for a local address. Other non-production processes can use loopback or Unix sockets without a marker. Avoid forwarding a production database through those addresses. If verification fails, check the selected project and marker permissions. Restart running processes after correcting environment files to drop existing connections.

The production runtime and scheduled Resend contact sync set both `VERCEL_ENV` and `NODE_ENV` to `production`. Keep this combination out of development. The pool check does not cover independent SQL clients, dumps or migrations. Those tools still need their own target checks.

## The dev marker

The ordinary Dev guard checks for a `dev` row in `pwusage_env.environment`. Provision it outside public and never through an application migration. Keep the separate migration scope absent from shared Dev. Pool checks do not distinguish isolated scratch from beta, so deny runtime access to scratch at the infrastructure boundary.

## Tests

From `cmd/next-app` in a clean environment with Node supporting native TypeScript and local PostgreSQL binaries, run

```sh
node --test scripts/dev-copy-policy/checks.mts
bash scripts/dev-copy-policy/check-scrub.sh
bash scripts/test-dev-migrations.sh
```

The second command creates a temporary socket-only cluster with synthetic current and earlier schemas. The broader application suite includes `npm run test:dev-copy:postgres` when dependencies are available. These checks provide no evidence about existing copies or live permissions.
