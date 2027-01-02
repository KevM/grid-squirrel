# Grid Squirrel web app

See [web feature ownership](src/features/README.md) for dependency rules and the Smart Shift example.

The support page lists the support email address and what to include when reporting a problem.

Grid Squirrel helps Powerwall owners track energy use and solar production, estimate bills and plan around time-of-use rates.

[PostgreSQL transactions](src/lib/pg-transaction.ts) handle commit, rollback and connection release for ordinary writes. Keep site locks and dependent writes inside the callback. Invalidate process caches after it returns. Precision-sensitive reads use the separate full-precision transaction opener.

[Today refresh](src/lib/today-refresh.ts) gates history imports on sample availability. [Live status refresh](src/lib/live-status-refresh.ts) owns power cache fallback and cross-instance claims. Both use [refresh state](src/lib/refresh-state.ts) for per-site throttles and failure classification.

[Fleet data contracts](src/lib/tesla-fleet-contract.ts) define the product, site, tariff and history payloads. Import them as types. [Fleet errors](src/lib/tesla-fleet-errors.ts) classify failures without loading the request client. Use [TeslaClient](src/lib/tesla-client.ts) for endpoint calls.

[Fleet transport](src/lib/tesla-fleet-transport.ts) owns per-request retry budgets and credential refresh. [Fleet responses](src/lib/tesla-fleet-response.ts) classify errors and regional redirects. [Rate limiting](src/lib/tesla-rate-limit.ts) distinguishes short in-process waits from deadlines passed to scheduled work.

For authentication alerts and independent uptime checks see the [observability runbook](../../docs/operations/observability.md#auth-abuse-and-production-health).

## Email templates and Frankie

The [announcement email kit](src/lib/email/announcements/README.md) has five examples, the shared HTML and plain-text renderer, local previews and single-recipient test instructions. See also the [Frankie artwork](src/assets/brand/frankie/README.md).

## Configuration

Create a `.env` file in the root directory (or use `env_file` in Docker) with the following variables:

### Required
- `DATABASE_URL`: Use local PostgreSQL for Development, marked Dev for Preview and the production project for Production. Keep the three scopes separate. See [database isolation](../../docs/dev-database-copy.md#application-connections).
    - **Important**: Use the **Transaction Pooler (IPv4)** connection string on port `6543` to avoid connection limits and ensure IPv4 compatibility in Docker.
    - Format: `postgres://[user]:[password]@aws-0-[region].pooler.supabase.com:6543/[dbname]?sslmode=require`
    - Make sure to explicitly provide the password (do not use the placeholder).
- `DATABASE_SSL_CA` (Optional): PEM of the CA that signs the database certificate. Remote databases are always verified (chain and hostname), by default against the Supabase Root 2021 CA bundled in `src/lib/db-ssl.ts`; set this only if Supabase rotates that CA or you use another host. `sslmode` and other `ssl*` URL parameters are ignored for remote databases; `localhost` and Unix-socket URLs keep their own settings.
- `DATABASE_SSL_CA_FILE` (Optional): Path to a CA PEM file, used when `DATABASE_SSL_CA` is unset.
- `NEXT_PUBLIC_APP_URL`: The base URL of your application. Used for API calls and OAuth redirects. Example: `http://localhost:3000`
- `DEV_TESLA_CLIENT_ID`, `DEV_TESLA_CLIENT_SECRET`: Dev credentials for `tesla:pwusage`.
- `DEV_TESLA_GRIDSQUIRREL_CLIENT_ID`, `DEV_TESLA_GRIDSQUIRREL_SECRET`: Dev credentials for `tesla:gridsquirrel`. Configure each app used for consent or refresh. See [production settings and cutover](../../Authentication.md#two-tesla-apps).
- `TESLA_CONSENT_APP` (Optional): The Tesla app new sign-ins consent through, `tesla:pwusage` (default when unset) or `tesla:gridsquirrel`. Existing connections keep refreshing through the app they were made with.
- `AUTH_SECRET`: Required for sign-in. Generate a unique local value with `openssl rand -hex 32` and store it in your ignored environment file. See [key isolation and rotation](../../Authentication.md#authentication-key-isolation).

### Optional / Integrations
- `DISCORD_ANNOUNCEMENTS_WEBHOOK_URL` sends, edits and deletes announcements only when Vercel identifies the deployment as Production. Keep it out of Preview and Development. The manual notification test takes only a commit SHA and uses a separate `DISCORD_TEST_WEBHOOK` for a test channel.
- Announcement writes and uploads require an administrator and a trusted browser origin. Uploads accept single-frame PNG, JPEG and WebP images up to 4 MiB and 16 million pixels. The server re-encodes images before publication.
- Configure `PROD_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN` only in Production and `DEV_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN` only in Preview and Development. Use distinct public stores. Missing configuration disables new admin image uploads (503). Existing URLs keep pointing to their original stores. Keep those assets available. The app does not fall back to the generic Blob token, managed store identity or private backup token.
- `RESEND_API_KEY`: Resend key for sending email. Use a sending-only, domain-restricted key; never a full-access key on Vercel. Unset means sends fail. See [Email](../../docs/operations/email.md).
- `EMAIL_ALLOWLIST`: Comma-separated addresses that non-production environments (beta preview, local) may email. Outside production every other address is suppressed. Set on Preview and locally; see [Email](../../docs/operations/email.md).
- `RESEND_WEBHOOK_SECRET`: Signing secret for the Resend delivery webhook (`/api/webhooks/resend`). Production only. Unset means the endpoint answers 503. See [Email](../../docs/operations/email.md).
- `ACCOUNTS_SIGN_IN`: set to `on` to enable emailed sign-in, `/account` and passkeys. Anything else (the default) answers 404 on those routes. Production stays off until launch. See [Authentication](../../Authentication.md) "Emailed sign-in and passkeys".
- `WEBAUTHN_RP_ID`: the host passkeys are bound to (beta: its own host, no scheme or port). Passkeys work only while `ACCOUNTS_SIGN_IN=on`, this is set and the request host equals it. Unset means no passkeys.
- `RESEND_FULL_ACCESS_KEY` and `RESEND_SEGMENT_ID`: script-only, for the daily contact sync (`scripts/sync-resend-contacts.ts`). Set them as GitHub secrets, never on Vercel. See [Email](../../docs/operations/email.md).
- `TOKEN_ENCRYPTION_KEYS` and `TOKEN_FINGERPRINT_KEY`: required to protect Tesla and TRMNL tokens at rest; see [Authentication](../../Authentication.md) for setup and rotation.
- `TRMNL_CLIENT_ID`: TRMNL plugin client ID for setup and required JWT audience. See [TRMNL authentication](../../Authentication.md#workflow-2-trmnl-install-and-configuration).
- `JWT_EXPIRY_DAYS`: Session duration in days (default: `7`).
- `JWT_REFRESH_THRESHOLD_HOURS`: Refresh token if expiration is within this many hours (default: `24`).
- `CRON_SECRET`: Per-environment bearer credential for requests from Supabase schedules. See [cron authorization](#cron-authorization).
- `DATA_RETENTION_DAYS`: Number of days of raw energy data kept before it becomes eligible for archival (default: `365`). It controls archive/trim eligibility, not automatic deletion.
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_HISTORY_BUCKET`: Cloudflare R2 credentials and bucket (`pwusage-history-prod` in prod, `pwusage-history-dev` in Dev/beta) for the history archive. Hosted archive jobs require all four. The local sandbox uses Docker S3Mock instead.
- `HISTORY_ARCHIVE_ENABLED`: set to `true` to let the daily archive cron run (unset in Dev and beta, where the copied job is a no-op).
- `HISTORY_ARCHIVE_KEY_PREFIX`: object key prefix inside the bucket (`dev/` in Dev/beta; empty in prod).
- `HISTORY_ARCHIVE_SITE_IDS`: optional comma-separated site ids to restrict archiving to (default: all sites).
- `HISTORY_ARCHIVE_YEAR_ROLLUP`: set to `true` to also roll completed years up into one object per site-year.
- `HISTORY_BACKFILL_ENABLED`: set to `true` to let the backfill cron walk site history back to install (prod only; it also needs the archive on, and refuses a dev-marked database).
- `HISTORY_BACKFILL_SITE_IDS`: optional comma-separated site ids to restrict the backfill to (default: all sites).
- `HISTORY_BACKFILL_MAX_DB_MB`: the backfill pauses while the database is larger than this (default: `220`).
- `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`: Apple Push Notification service token-auth key (10-character Key ID, Team ID, and the full `.p8` PEM; `\n` escapes accepted) for battery hold Live Activity updates. `APNS_BUNDLE_ID` is optional (default `fm.rodeo.pwusage`). Set the base ID only. Sandbox pushes append `.debug` to match the development app. Without them the delivery cron does nothing. Production APNs is used only when `VERCEL_ENV=production`; Preview deployments send sandbox pushes only. Setup steps: [Live Activity delivery](../../docs/battery-hold-live-activity-delivery.md).
- `EV_TIMELINE_ENABLED=1` enables the internal [Smart Shift timeline baseline](src/features/ev-calendar/README.md#timeline-baseline). It defaults to off and leaves the existing forecast available.
- `APPLE_MAPS_TEAM_ID`, `APPLE_MAPS_KEY_ID`, `APPLE_MAPS_PRIVATE_KEY`: Apple Maps Server API key (10-character Team ID and Key ID, and the full `.p8` PEM; `\n` escapes accepted) for calendar trip geocoding and driving distances. Without them calendar sync records `maps_unavailable` and makes no Maps calls. See [`src/features/ev-calendar/README.md`](src/features/ev-calendar/README.md).

### Deployment & CI (GitHub Actions Secrets)
These variables are set as Secrets in your GitHub repository for automated deployments, backups, and migrations:
- `DATABASE_URL`: The production database connection string. Used for running production migrations and creating pre-migration backups.
- `DEV_DATABASE_URL`: Connection string for the preview/staging database (PR migration verification uses disposable PostgreSQL).
- `DEV_CRON_SECRET` and `PROD_CRON_SECRET` are manual provisioning inputs. Keep them in separate GitHub environments.
- `BACKUP_BLOB_READ_WRITE_TOKEN` is for the private backup store only. Only the backup workflow needs it for daily and pre-migration uploads and retention.
- `VERCEL_TOKEN`: Vercel Personal Access Token for CLI-based deployments.
- `VERCEL_ORG_ID`: Your Vercel Organization/Team ID.
- `VERCEL_PROJECT_ID`: Your Vercel Project ID.
- `DISCORD_WEBHOOK`: Discord Webhook URL for Build/Deploy status notifications.

## Bill summary Wasm preview experiment

On a Vercel preview, open a home's **Estimated Bill** to price its rate buckets
with the Swift code from `PWUsageCore`. Add `billPricing=typescript` to the URL
for the control. Both paths use the same energy reads and bill display. The
preview retains canonical TypeScript prices if Wasm fails or the results differ.

Use runtime events `bill-pricing.wasm.initialized` for module read, compile and
instantiation time, and `bill-pricing.preview` for the selected engine, first use
in the instance, and per-request pricing time. Compare `page.completed` for
end-to-end page time with the same home and billing dates. Wasm's first use in
a process and a Vercel function cold start are distinct measurements.

Compare `data.runtimeId` on site page completions and Core initializations within a deployment.
It identifies the Node process object with a random UUID. Different `data.wasmLoaderId`
values on the same runtime indicate separate loader evaluations. Neither identifier
establishes a platform cold start. Check Vercel's functionStartType for that request.

The forecast bridge returns raw UTC history hours with the intervals in one call.
Core excludes hours with gaps or overlaps. The Web bridge retains 0.1 Wh precision.

For a controlled preview, set `PWUSAGE_WASM_RAW=1` at build time to trace an
uncompressed copy instead of Brotli on the same Core routes. This increases
each traced copy from about 2.9 MB to 10.2 MB. Both CI size limits still apply.
Confirm `source=raw`, check package sizes and compare request latency by function
start type against a default deployment of the same commit. Local builds with
the Swift output present report `disk` and bypass both experiments. Remove
the flag and rebuild to restore Brotli. The Brotli bypass only applies to Brotli builds.

By default the web build stages a Brotli copy for the routes in
`scripts/core-wasm-routes.json` and checks their Next.js file traces. It keeps the raw module under `public/wasm` for CDN fallback. Local runs prefer the
raw Swift build. On Vercel, check `bill-pricing.wasm.initialized` for
`source=brotli` and compare `page.completed` with the previous deployment.
`readMs` includes decompression and digest verification. Do not add
`decompressMs` again. A `bill-pricing.wasm.bundle-fallback` warning identifies
the failed stage before a CDN retry. Set `PWUSAGE_WASM_BROTLI=off` and redeploy
to bypass decompression if cold requests regress.

Set `PWUSAGE_WASM_BACKGROUND=1` at runtime to start Core on the first authorized
site visit to any tab, including History and Settings. This takes precedence over
`PWUSAGE_WASM_EARLY`. Next.js `after` keeps the existing promise alive after the
response within the route timeout. Later requests benefit only on the same runtime.
Compare `bill-pricing.wasm.initialized` with subsequent `page.completed` events by
deployment and runtimeId. Check Vercel function duration and CPU alongside TTFB.
Watch for `site.wasm.background-failed` (loader failure) and
`site.wasm.background-unavailable` (registration failed) in runtime logs.
Unset both warmup flags and redeploy to restore tab-specific loading.

For a separate site-page experiment, set `PWUSAGE_WASM_EARLY=1` at runtime.
The site page starts Core without waiting when its server module loads. This may
happen on the first request, including History, Settings or signed-out visits.
It does not guarantee work before traffic arrives. Other routes keep their normal
startup. Check `data.prewarmStatus` on `site.wasm.prewarm` for pending, ready or failed.
Age and elapsed time refer to the original attempt. Initialization outside a
request can appear only in runtime logs. Compare page time and platform TTFB by
tab and function start type. Unset the flag and redeploy to restore lazy startup.

The server passes IANA transitions to Core for Savings and Solar Health, including
the 30-year Payback projection. Keep the Wasm target on FoundationEssentials.
Importing full Foundation can pull in the entire ICU data archive. CI checks
the optimized module against 12 MB raw and 3.5 MB Brotli limits during the
web build. Run `CI=true node scripts/stage-core-wasm.mjs` after building with
Binaryen to check both limits locally.

The change classifier prepares Wasm on the same Linux runner for code changes.
CI restores the shared Wasm binary before starting Swift.
The key covers the Swift source tree, bridge, build script, Swift version, and
workflow pins. A miss builds the shared `PWUsageCore` Wasm binary (`wasm/pwusage-core.wasm`,
bridging Bill Pricing, Solar Layout Detection, Solar Forecasting, Smart Shift,
Solar Health, Savings, and Payback) with Swift 6.4.3, optimizes it with
`wasm-opt -O1`, and transfers it to the web test, build, and preview jobs as a
short-lived workflow artifact. CI validates the module on both paths.
The multi-year solar analysis integration suite runs on its own runner. Two
Vitest shards split the remaining files, each with a private PostgreSQL cluster.
CI caches PostgreSQL 17 binaries by runner image and checks that they can
initialize a cluster before use. It never caches the test databases.
Run `npm run test:compact` locally to exercise all three together.

On the Estimated Bill tab, the preview starts
warming Wasm concurrently with the page's database reads. The preview upload
includes the generated binary. To run the Wasm integration tests locally,
install the Swift release pinned in `.swift-version` and its matching full Wasm
SDK (and optionally Binaryen for `wasm-opt`), then run
`bash scripts/build-pwusage-core-wasm.sh`. With
[swiftly](https://www.swift.org/install/), `swiftly install` in this directory
installs the pinned release and the script uses it automatically. Without
swiftly on macOS, the script falls back to a matching toolchain in
`~/Library/Developer/Toolchains`, because Xcode's own `swift` is a different
release that the Wasm SDK rejects. The SDK install command is in the
`scope` job of `.github/workflows/ci.yml`. When you bump the
release, update `.swift-version`, the CI container tag and the SDK URL together.

## Home creator

New Homes record the creating account in `Site.created_by_user_id` on insert. It supplies historical
evidence only and grants no permissions. Connection failover, refreshes and rejoining leave it alone.
A null value means the creator is unknown or the account was deleted. Never infer the creator from
`user_id`, `tesla_connection_user_id` or the oldest remaining membership.

### Home Membership comparison

`HomeMembership` is a shadow model. Existing access checks, archive holds, system
selection and caller-specific commands remain authoritative. No invitations, removal
endpoint or historical notifications ship with this migration. Older builds can keep
writing `SiteMember`. Leave the additive schema in place on rollback.

A new Home records its creator as an explicit Admin. The initial backfill requires
both recorded creator evidence and current membership. Leave other Homes without an
Admin until the [legacy assignment](#one-time-powerwall-admin-assignment) or verified recovery. Later Tesla discovery only supplies conditional Members.
An explicit membership can outlive a mapping. A Home suspension survives rediscovery.
A `HomeMembershipRemoval` prevents the shadow membership from returning even after a
resource change. It does **not** revoke legacy access. Before accepting removal requests,
revoke legacy access and connection selection in the same transaction, authorize the
acting Admin and preserve pending Battery Saver restoration.

The comparison uses a provisional 48-hour lifetime for Tesla evidence to allow one
missed daily check. A revoked grant invalidates previous evidence even on token replacement.
A transient error alone does not. Revisit this window before enforcement. The view compares
membership only, excluding global archive pauses, session checks and equipment permissions.
Scrubbing removes credentials, so a copy cannot measure live grant eligibility.

For a read-only aggregate on an approved database, count disagreements in both directions
and Homes without an Admin. Resolve these before enabling new joins or changing readers.

```sql
SELECT legacy_access, candidate_access, count(*) AS system_accounts
FROM home_membership_comparison GROUP BY 1, 2 ORDER BY 1, 2;

SELECT count(*) AS homes_without_active_admin FROM "Home" h
WHERE NOT EXISTS (SELECT FROM home_membership_comparison c
                  WHERE c.home_id=h.id AND c.role='admin' AND c.candidate_access);
```

Run `bash scripts/test-site-membership.sh` for backfill and lifecycle tests and
`bash scripts/test-dev-migrations.sh` for calendar, ignored place, TRMNL and OAuth revocation.

### Home Admin reconciliation

Run `psql -X -q -f scripts/home-admin-inventory.sql` in a fresh, approved read-only
owner session before scrub and after rehearsal. This report counts each Home once.
The [rollout comparison](#home-rollout-readiness) also counts retained historical
Homes without Admins. Use the inventory to separate those from recovery work.

- `admin` has an active explicit Admin. Keep that assignment.
- `cutoff_candidate` predicts retirement under the current eligibility rules.
  Recheck after activation. Leave `retired` systems isolated.
- `hold_*` requires investigation. Check parent links, grouping, archive erasure,
  previous access decisions, dormant Admins and current access. Never clear a
  suspension or removal to make recovery pass.
- `review_shared` always requires manual review. For `review_single`, check the
  [legacy assignment rules](#one-time-powerwall-admin-assignment) first. The member
  count includes dormant mappings. Only currently eligible members have a review
  fingerprint. Neither a Tesla grant, sole membership, a verified email nor the
  account selected for collection establishes authority over a Home.

#### One-time Powerwall admin assignment

Use this path for existing single-member Powerwall Homes. Leave both
`HOME_ADMIN_REQUESTS` and `HOME_ADMIN_CLAIMS` off. Deploying the migration
installs the views and operator function without granting any roles.

Eligibility starts with the original `legacy_claim_candidate` membership.
Require current Tesla proof, an active ready connection, hardware identity,
positive battery count and a single member with no creator record, pending
offer, request, decline, removal, suspension, archive hold or retirement.
Email confirmation is still part of sign-in. It is not needed to assign the role.
Keep shared Homes and exceptions on manual review.

1. In a private read-only owner session, review `legacy_admin_candidates` and
   capture `SELECT homes, accounts, fingerprint FROM public.legacy_admin_batch`.
   Compare with the inventory above and investigate any unexpected difference.
   Keep the fingerprint private. Rehearse on isolated data before activation.
2. During the approved maintenance window, bind the previously reviewed value
   to `SELECT public.assign_legacy_home_admins($1)` in a short read-committed
   transaction. The batch briefly blocks writes. Check the returned count
   before committing. On a mismatch, lock timeout or GS016, roll back and
   reassess. Never feed a live subquery into the assignment.
3. Rerun the inventory. Confirm each assigned membership is explicit with
   `legacy_admin_assigned_at` set. Assignment records no user request or acceptance.
   Existing Admins, equipment authorization and Tesla connections stay unchanged.
   Disabling web features does not reverse assignments. Correct an erroneous
   role only through a separately verified access decision.

The server reads `legacy_admin_notice` for the signed-in account and system.
Assigned members see a dismissible notice on web and iOS and their role in Settings.
For the iOS app, `/api/sites` includes an optional account- and site-specific
`homeAdminNoticeKey`. It grants no access. Display requests omit it. If the lookup
fails, check `home.admin.notice.failed`. The site list remains available.
No confirmation, email send or web write is involved. Verify browser-facing
database roles have no privileges on the batch, notice or assignment function.

#### Web requests

Deploy the request migration first. Only enable `HOME_ADMIN_REQUESTS=on` with
`SITE_MEMBERSHIP_ENABLED=true` and `ACCOUNTS_SIGN_IN=on` during a staffed review
window. Test that the server database role can read the private status view and
execute the request function. Keep these objects inaccessible to browser-facing
database roles. Switching both modes off also stops web withdrawals, so pause
decisions and handle any outstanding withdrawal requests through support first.

After email confirmation, eligible members see **Confirm your home** on the
web dashboard. **Not now** dismisses the prompt for the tab session. Settings
keeps it available. Both attestations are required. The member can check status,
withdraw a pending or held request or review changed details again. A hold
blocks approval and new consent. Members who retain read access can still withdraw. A submission grants
no permissions. A decision appears on the next page load. No automatic mail is sent.

In an owner-only session, check the queue regularly. Include held and stale
requests when checking for competing claims. Restrict results to case handlers.

```sql
SELECT m.home_id, m.account_id, m.admin_request_id, m.admin_requested_at,
       coalesce(v.status, 'held') AS status, v.fingerprint
FROM public."HomeMembership" m
LEFT JOIN public.home_admin_request_status v USING (home_id,account_id)
WHERE m.admin_requested_at IS NOT NULL AND m.admin_declined_at IS NULL
  AND m.recovery_case_id IS NULL
ORDER BY m.admin_requested_at;
```

#### One-time single-member claims

The original claim migration marked single-member Tesla memberships with current
proof, unknown creators and no prior request. Only those original rows can qualify.
Deployment grants no roles. Keep both recovery switches unset until rollout.

For the previous opt-in policy only, deploy the self-service, scoped web-query and claim-lock
migrations first. Check the server role can execute `read_home_admin_request`,
`home_admin_review_for_site`, `is_legacy_cutoff_candidate`, `accept_home_admin`,
`claim_home_admin` and `change_home_admin_request`.
Browser roles must have none of these privileges. With `ACCOUNTS_SIGN_IN=on` and
`SITE_MEMBERSHIP_ENABLED=true`, set `HOME_ADMIN_CLAIMS=self-service`. Leave
`HOME_ADMIN_REQUESTS` off to keep the manual queue closed to new requests. Existing
requests remain withdrawable, and any staged operator offer takes precedence over
self-service and remains claimable. Compare eligibility before rollout in a read-only
owner session.

```sql
SELECT count(*) AS eligible_now FROM public.self_service_home_admin;
```

Members confirm their sign-in email in Account. The sole member must still have
current Tesla membership proof and an active, ready connection. The member must
attest to authority and accept continued access after disconnecting Tesla.
Acceptance grants explicit Home admin access immediately using row-level locks on
the target Home (`User`, `Site`, `SiteMember`, `Home`, `HomeMembership`) plus a
brief `SHARE` lock on `ArchiveErasure`, and records the decision UUID and time.
No operator offer is required. Equipment access stays separate. A new member,
Home suspension or removal decision retires eligibility. Shared Homes, prior
requests and exceptions stay on the manual path. `POST /api/site/[id]/home-admin-request`
enforces per-account and per-IP hourly rate limits. To pause, unset `HOME_ADMIN_CLAIMS`
and redeploy. Accepted roles persist and remain protected from orphan cleanup even
when `HOME_MEMBERSHIP_READS` is unset.

##### Previous preapproval mode

`HOME_ADMIN_CLAIMS=on` retains the original operator offer flow only with
`HOME_ADMIN_REQUESTS=on`. Verify the server role can execute `read_home_admin_request`,
`home_admin_review_for_site`, `is_legacy_cutoff_candidate` and `claim_home_admin`
before using it. (`home_admin_offer` remains an operator-only view.)

Members without an email must first add and confirm one in Account. After the
independent authority and account checks below, an owner can approve a specific
case **before** the member accepts. In a restricted session, record the reviewed
`home_id`, `account_id` and `form_key` from `home_admin_request_status` and a new
case UUID. Bind those four values in order. Never use an inline lookup for the
reviewed key. Require exactly one updated row.

```sql
UPDATE public."HomeMembership" m
SET admin_offer_key=$3, admin_offer_id=$4, admin_offer_until=now()+interval '7 days'
FROM public.home_admin_request_status r
WHERE m.home_id=$1 AND m.account_id=$2 AND m.legacy_claim_candidate
  AND r.home_id=m.home_id AND r.account_id=m.account_id AND r.form_key=$3
  AND r.status='available' AND r.request_id IS NULL AND m.admin_offer_id IS NULL;
```

Confirm that the case appears in `home_admin_offer`. Stop and reassess if absent.
The member can accept both responsibilities on the dashboard or in Settings.
Acceptance rechecks eligibility and records the case and explicit role together.
Verify the result as in step 4 below. Shared Homes and ordinary requests continue
through manual review. To revoke an unused offer, clear all three offer fields
for its exact Home, account and case UUID. Use a new UUID for any replacement.
Turning off claims leaves ordinary requests and withdrawals available. Revoke
outstanding offers before re-enabling. Disabling claims preserves accepted roles.

#### Operator decision

**Recovery changes durable access.** Deployment and the report make no assignments.
Keep household management off while active Homes remain unresolved. Rehearse with
synthetic cases first. For manual recovery, require a separately approved case for each Home.
Legacy assignments use the separate batch above. Self-service claims record acceptance directly.

1. Verify control of the exact signed-in account and independent evidence of
   authority over the Home. Review all members and any competing claims. Stop on
   ambiguity. Obtain the member’s acceptance of Admin responsibility and continued
   access to history after Tesla disconnection. Keep evidence, reviewer, approval,
   time and the target Home/account pair in a restricted case record.
2. Match the pending request to the verified Home and account. Record the request
   UUID as the case UUID and save its reviewed fingerprint privately. Require a fresh
   submission for stale evidence. Resolve competing claims before approval. For an
   independently reviewed decline, bind the Home UUID, account ID and request UUID
   to `SELECT public.decline_home_admin_request($1,$2,$3)`. Record the outcome.
   A decline leaves access unchanged and directs the member to support for follow-up.
3. Only after approval, bind the Home UUID, account ID, previously reviewed
   fingerprint and unique case UUID to
   `SELECT public.recover_home_admin($1,$2,$3,$4)` in a short, standalone
   read-committed transaction. The function briefly blocks writes during recheck.
   Never substitute a live fingerprint in the call. The operator verifies evidence
   and acceptance outside the database. The UUID references that decision.
4. Confirm the selected membership is an explicit Admin with the matching
   `recovery_case_id`, rerun the inventory and record the outcome. The reference
   lasts for the membership lifetime. On `GS015`, lock timeout or duplicate case,
   stop and reassess the current state. No creator, Tesla grant, system connection
   or application-wide role changes. Recovery does not enable any rollout flags.

### Unmapped Home reads

Keep these server settings unset during shadow evaluation. Both readers require
`SITE_MEMBERSHIP_ENABLED=true` and the Home migration. Apply the same settings to
web and background workers. The older owner-only importer cannot preserve sharing.

| HOME_MEMBERSHIP_READS | Systems visible to a signed-in account |
| --- | --- |
| Unset | Current legacy behavior |
| `compat` | Existing mappings plus explicit Home members, including those without Tesla |
| `home` | Explicit members plus mapped conditional members with current verification |

**Saved history while disconnected**

With a Home reader enabled, a signed-in member who still has read access can
browse downloaded days on the web History tab. The selected system connection
determines whether to sync. Another member’s healthy connection can still supply
updates. Without a usable connection, the chart reads stored days, skips live
polling and hides import prompts. If the credential lookup itself fails, check
`site.connection.lookup.failed`. A failed day read is distinct from an empty day.
No stored reading grants access. The day endpoint checks membership before
returning data or honoring a cache validator.

Both new readers honor account status, suspension, removal and archive pauses. They
preserve explicit membership during account deletion and orphan cleanup. Even a
suspended explicit member counts for retention. The legacy duplicate merge tool
cannot combine Home decisions and refuses to run in these modes.

`HOME_AUTOMATIC_JOINS=off` pauses new joins to existing systems in shared reconciliation
independently of sign-in. Existing mappings still refresh and new systems can be created.
Both Home readers require explicit membership to attach a mapping to an existing Home,
even if the join pause is unset. No automatic conditional admission or invitations ship here.

Before enabling either reader, resolve the comparison above, verify removal also retires
the associated mapping, and check access with older clients and a real invited account.
Rehearse `compat` first. For rollback from `home`, return to `compat` and leave shared
reconciliation on. This restores legacy eligibility for mapped members whose Tesla proof
expired. Once unmapped members exist, turning both readers off or reverting to an older
build could hide their Homes and make their data eligible for cleanup.

Run `bash scripts/test-site-membership.sh` and `npm run test:hold:postgres` for
disposable database checks. See [session authorization](../../Authentication.md#home-read-permissions)
for the access boundary.

### Home invitations

The database supports invitations. No route issues links or sends mail yet.
Keep Home reads enabled before exposing this flow. Only a current Home Admin
with a verified email can issue or revoke a link. Pass the active session’s
account ID and version to each operation. Use bound parameters and never log
the email, secret, or invitation URL.

- `issue_home_invitation` returns a cancellation ID and a one-time secret.
  Deliver the secret only to the requested address. Links expire after seven days.
- `revoke_home_invitation` takes the cancellation ID scoped to the Home.
- `accept_home_invitation` requires the matching verified email. Call it only
  after an explicit confirmation. It creates an explicit member without a Tesla
  mapping. Existing memberships and removal records require separate decisions.

Run `bash scripts/test-dev-migrations.sh` for the isolated invitation checks.

### Inventory before changing Home ownership

Use [the read-only report](scripts/home-dev-ownership-inventory.sql) only on an
[approved isolated migration copy](../../docs/dev-database-copy.md#required-ci-and-operations-hooks).
With the scratch connection already configured for psql, run from `cmd/next-app` in a fresh session.

```sh
psql -X -q -f scripts/home-dev-ownership-inventory.sql
```

The report counts Homes and membership rows, including suspended members. A departed creator
has a recorded account but no membership in that Home. Deleted creator accounts leave a null
reference and count as unknown. These counts cannot establish Admin rights.

The migration scrub clears connection selections, so the last three counts default to
`unknown`. Only during the approved **before-scrub** rehearsal, add `-v before_scrub=true`
to count missing selections, selections without a matching membership, and accounts
selected by multiple Homes with matching memberships. These measure stored relationships
regardless of grant health. The report never reads credentials. Run
`bash scripts/dev-copy-policy/check-scrub.sh` to exercise both modes with synthetic data.

## Home rollout readiness

Run the [aggregate report](scripts/home-rollout-readiness.sql) after the billing
migration on an [approved isolated migration copy](../../docs/dev-database-copy.md#required-ci-and-operations-hooks).
Use a fresh psql session with the scratch connection already configured. The scope
guard rejects shared Dev and expired copies. The report uses one read-only snapshot,
fails if row security would filter results and prints counts only.

```sh
psql -X -q -f scripts/home-rollout-readiness.sql
```

During the approved pre-scrub step only, add `-v before_scrub=true`. The operator
must identify this stage. Scrubbing clears selections and changes account eligibility,
so the default reports those measures as `unknown`. Treat errors, missing coverage
and unknown counts as incomplete evidence. A successful exit means the report ran.
Review each result before changing its corresponding reader.

| Result | Decision |
| --- | --- |
| Parents | Investigate broken links and unlinked Homes or Utility Services. The provisional model still requires one of each per system. |
| Connections | Expect zero missing, extra or changed mirrors and broken selections. Review unselected systems individually. Verify [live shadow comparisons](#collection-read-rollout) separately. |
| Membership | Gains and losses count system/account pairs relative to legacy access for each mode. Explain each difference and resolve Homes without an active Admin. Test session, archive and command gates separately. |
| Billing | Expect one checked cycle per system, zero cycle and owner differences and zero invalid tariff links. Zero rows for a category give no coverage. Check [closed bill totals](#utility-service-billing) separately because matching inputs alone cannot verify pricing. |

Run `bash scripts/test-dev-migrations.sh` for synthetic checks of both modes,
deliberate drift, redaction after scrubbing and rejection of expired scratch.

### Legacy cutoff inventory

Use the [account report](scripts/legacy-cutoff-inventory.sql) to rehearse the
[one-time cutoff](../../docs/superpowers/specs/2026-12-16-disconnected-tesla-design.md#one-time-legacy-account-cutoff).
Run from a fresh psql session with an approved read-only connection to an unscrubbed
snapshot with the legacy onboarding cutoff migration installed and permission
to read its eligibility view and underlying tables. Scrubbing disables users and
changes authorization evidence. Keep results
private. The report uses one read-only transaction and emits only counts.

```sh
psql -X -q -f scripts/legacy-cutoff-inventory.sql
```

Each account appears in one disposition, using the first matching reason. The
second count measures distinct system/account pairs and can include multiple
systems per account. An absent disposition has zero accounts. Check the totals
against the inventory before drawing conclusions.

- **Candidate** requires an active account, a recorded unresolved outage, revoked
  authorization, reconnect required and only expired Tesla memberships. An old
  login date or expired proof alone is insufficient.
- **Exclude** preserves accounts with explicit membership, intentional disconnect,
  current verification, no confirmed loss, inactive status or no links.
- **Review** holds back the entire account for suspension or removal, Battery Saver
  work, pending archive erasure, shared systems or hardware, inconsistent ownership
  or missing hardware identity. Resolve the cause and rerun to expose other issues.

The report and the operator’s review share one eligibility view. The migration
creates empty tables. Neither deployment nor reporting freezes accounts or changes
access. To review a proposed cohort privately, the database owner can run
the following query in a read-only session. Review the number of paired and pending
TRMNL installations before approval. Keep the fingerprint private. Changes to the
cohort, equipment, Home or display identities require a new review, including any
approval obtained before the TRMNL retirement migration.

```sql
WITH displays AS (
  SELECT t.uuid, t.installed_by_user_id IS DISTINCT FROM e.account_id AS blocked
  FROM public.legacy_cutoff_eligibility e
  JOIN public."SiteMember" m ON m.user_id=e.account_id
  JOIN public."TrmnlInstallation" t ON t.site_id=m.site_id
  WHERE e.disposition='candidate'
)
SELECT accounts, systems, fingerprint,
  (SELECT count(*) FROM displays WHERE NOT blocked AND uuid IS NOT NULL) AS paired,
  (SELECT count(*) FROM displays WHERE NOT blocked AND uuid IS NULL) AS pending,
  (SELECT count(*) FROM displays WHERE blocked) AS unresolved
FROM public.legacy_cutoff_review;
```

**Do not activate in production.** First rehearse the full cutover on an isolated
copy, review invitations and retention, confirm shared-site reconciliation on every instance
(`SITE_MEMBERSHIP_ENABLED=true`), drain old writers and get explicit approval.
Apply the schema before deploying the new login code. Keep the new code and
membership mode in place after activation.

In a disposable rehearsal, the owner supplies the previously reviewed fingerprint
to `activate_legacy_setup(text)` in a short read-committed transaction. Never use
a fresh inline query. The function calls `freeze_legacy_cutoff(text)` itself.
Calling the snapshot function separately consumes the one-time freeze without
activating fresh setup. The transaction briefly blocks writes, rechecks eligibility
and aborts on a lock timeout, changed or empty cohort, or dependent calendar
subscriptions, ignored locations or TRMNL installations with a missing or mismatched
installer. Resolve those dependencies before trying again. A committed freeze survives account cleanup.

Activation deletes paired and pending TRMNL installations only for the exact retiring
account and system together, including stored tokens and display preferences. This
ends local access without contacting TRMNL. Returning users must set up their
displays again after reconnecting. Deployment alone leaves every installation intact.

Activation invalidates old sessions and removes the selected Tesla memberships,
connection selectors and dependent grants. Memberless systems retain their data
under the existing 30-day orphan retention policy. A retired system cannot be
reclaimed. Later disconnects do not expand the cohort.

After renewed authorization and discovery, each new setup uses a `setup-<uuid>`
internal ID for the system, rates and archive keys. Keep the Tesla alias on the
membership for API calls. The new Home gets its own creator role and Utility
Service. An existing explicit invitation remains independent of hardware identity.

Returning accounts use normal onboarding and the usual full-history eligibility
and opt-in rules. Tesla can supply readings from before setup. No stored readings,
bills, rate plans or settings move from the retired Home. The explicit creator
membership on the new Home satisfies the membership guard.

If a Tesla ID matches a retained retired system and the cutoff records do not
attribute it to this account, keep the discovery-time limit even when both
accounts are returning. The immutable `Site.fresh_history_start` still protects
these and previously bounded systems. The importer filters samples before that
instant and the archive rejects earlier writes. Only a returning creator with
this limit gets the web setup notice. Check `site.returning-setup.failed` for
lookup failures. No existing boundaries change on deploy.

Run `bash scripts/test-dev-migrations.sh` for isolated cutover and rollback tests
and `bash scripts/test-site-membership.sh` for login and equipment matching.

## System Connection migration

During the [mirror phase](db-migrations/20261225224517_mirror_system_connections.sql),
write Tesla mappings through `SiteMember`. Its row trigger mirrors
inserts and updates into `SystemConnection` in the same transaction. A foreign key
cascades deletions. This covers older deployments, including remaps and system merges.
The selected account stays in `Site.tesla_connection_user_id`. At commit, any selection
must have a matching connection for that Energy System.

`energy_system_id` is the existing `Site.id`. For Tesla, `account_id` identifies the
`User` holding the grant. Credentials stay there. The mirror contains the provider
resource ID, last observation, command denial and suspension. It grants no access.
Before separating Membership from the mapping, replace the temporary dependency
on `SiteMember` and move writes to the new model.

Run `bash scripts/test-site-membership.sh` to compare both tables on disposable PostgreSQL.
`bash scripts/test-dev-migrations.sh` also checks that a migration copy fails scrubbing
if the trigger missed a resource update. Application rollback can keep the mirror installed.

### Collection read rollout

`SYSTEM_CONNECTION_READS` is server-only and independent of `SITE_MEMBERSHIP_ENABLED`.
It controls the resource ID returned by `UserRepo` for selected accounts and pinned
requests, including the final mapping check before a Fleet request.

| Value | Behavior |
| --- | --- |
| `legacy` (default, also used for unknown values) | Query only the existing mapping. |
| `shadow` | Compare both mappings in one SQL statement and return the legacy resource. |
| `system` | Use the System Connection resource when both agree. Fall back to the legacy resource on a missing or inconsistent mapping. |

Both paths use the same system and account keys, account credentials and membership
checks. Compare resource, suspension and command denial in PostgreSQL. If the mirror
schema or privilege is missing, retry the legacy SELECT once. Do not retry timeouts.
No comparison sends a second Fleet request. Failover, outage timestamps, refresh
claims, command permissions and eligibility for restoring an existing hold stay unchanged.

Before enabling `system`, verify the database backfill and [comparison events](../../docs/operations/observability.md#system-connection-reads)
for selected and pinned lookups over a daily reconciliation cycle. Investigate every
mismatch. Set `legacy` and redeploy to roll back without stopping the mirror.
Exercise each mode locally with `SYSTEM_CONNECTION_READS=system bash scripts/test-site-membership.sh`,
substituting the desired value.

## Provisional Homes and Utility Services

The [parent migration](db-migrations/20261226101704_provisional_home_utility_service.sql)
assigns each Energy System (`Site`) its own Utility Service and Home. Both receive
independent UUIDs. These provisional links make no claim about the actual number
of properties, meters or bills. Client IDs and equipment controls stay system-specific.

Legacy writers omit `utility_service_id`. A default allocates the service ID, then an
after-insert trigger creates both parents for a successful insert. An upsert that
refreshes an existing system leaves its parents alone. The foreign key is deferred
until commit. Removing a system also removes its two provisional parents. The sandbox
seed preserves the target database’s service ID.

Before sharing either parent, replace this cleanup behavior, the reassignment guard
and both one-to-one constraints. Verify permissions and metering independently before
enabling grouping. Application rollback can leave these tables and triggers installed.

## Utility Service billing

The [billing migration](db-migrations/20261226112556_utility_service_billing.sql)
attaches existing tariff versions, actual and reference periods, selections and utility
metadata to each system’s provisional Utility Service. It preserves IDs and historical
bill references. Legacy writers supply the system ID and triggers derive the local
service. Billing day and confirmation changes still go through `Site` and update
`UtilityService` in the same transaction. Sandbox seeds run with triggers disabled, so they
resolve each row’s service from the local system and mirror its billing cycle explicitly.

Leave `UTILITY_SERVICE_BILLING_READS` unset for deployment. On a migrated, scrubbed
copy, compare the same closed billing cycles with the default reader and with
`UTILITY_SERVICE_BILLING_READS=service`. Include a rate change and a manual override.
Check cycle boundaries, tariff IDs, reference periods and totals before enabling
service reads. Roll back by unsetting the variable and redeploying. Keep the schema
and triggers in place.

Readers derive the service from the authorized Energy System. Tesla rate sync still
requires the caller’s mapping to that system. Sharing a service between systems
requires replacing the single-system write path and agreeing on meter coverage first.

## Home authorization

Administrator roles grant platform operations only. Battery Saver starts and rate plan sync use the
signed-in member’s own Tesla mapping, checked again before each request. Tesla enforces command
permission. Emergency pauses and restoration of an existing hold remain independent.
Manual Battery Saver restore requests can include `expectedHoldId` to reject a replacement hold.
Older clients that omit it retain the existing site-level restore behavior.
The iOS setup preview uses a separate, uncached `GET /api/site/[id]/battery-hold/reserve`.
It checks the same personal mapping and reads only Tesla site info on demand. The response
contains the home ID, reserve percentage and lookup time. The normal status GET stays database-only,
and starting Battery Saver always reads the original reserve independently.

A suspended membership with an active hold blocks another start on a possible replacement
until the equipment can be distinguished or the hold ends. This also applies when sharing
is disabled. Battery Saver checks for missing hardware IDs before claiming a home and
stops if the reserve read identifies different equipment. Account deletion checks the live
reserve before restoration, including for homes that are hidden from the preview.

Support requests go to the email address on `/support`. The removal migration drops all
legacy diagnostic grants and audit records and unschedules their purge job.

## Site Settings

Site Settings opens an overview with links to Utility, Solar
System, Display, People, Connections, and Battery Saver. Each link opens a
focused view of the same home. Connections groups Tesla Powerwall under Energy Systems when account sign-in is on,
TRMNL setup and preview under Displays, and AI assistants and billing integration tokens under Apps & Data.
The Tesla screen at `/account?section=tesla` needs no home. The original `/account` callback
keeps connection feedback and recovery available after consent and for people without homes. The installer confirms
which home will share energy data, even when there is only one home.
If Configure opens before
TRMNL finishes linking a display, it retries the protected read for ten seconds.
[Repeated setup](../../Authentication.md#workflow-2-trmnl-install-and-configuration)
reuses a matching pending installation. A verified plugin ID reserved by another
setup returns a conflict. Configure retries cannot replay a missed webhook.
If it still cannot open, the installer can use Connections → Screens for a linked
display. Setup Required QR codes go through sign-in to `/trmnl/recover` without
a device identifier. Older codes can reach the same guide from Configure.
The guide returns from Tesla to check eligible homes again. Only a new TRMNL
installation can replace a removed pairing. Check `trmnl.manage.unavailable` in Axiom for the reason (`uuid-not-linked`,
`different-installer` or `home-access-denied`). A failed save keeps edits on
the form. After reinstalling, open Configure on the current plugin. An old
tab still points to the previous installation. For rejected saves, see the
[TRMNL save diagnostics](../../docs/operations/observability.md).

Paired displays replace all layouts with a Tesla account QR when reconnection
is needed after shared Home failover, or when the latest energy interval is
at least an hour old. The latter is a delay, not proof of revoked access.
The time shown is the last energy reading in the home’s time zone. A live
battery sample cannot advance it. With no reading yet, the display shows a
waiting message. Eligible background refreshes continue and the next fresh
poll restores the dashboard. See `trmnl.markup.readings-paused` in Axiom by
`data.reason` (reconnect, delayed or waiting). Setup and email confirmation
take precedence. Site previews remain available for layout editing.

The TRMNL energy chart shows today's solar forecast as a dotted line when a
usable forecast is cached. Forecast refreshes run after the markup response.
TRMNL mashups follow the active screen's energy and battery chart selections.
When both are selected, vertical halves stack the charts and horizontal halves
place them side by side. Half panes plot measured power in kW and battery level
in percent. Quadrants use simplified trends for home power and battery level.
The home total is today's energy in kWh. Forecasts remain full-screen only.
Charts take priority over other components. Without either chart (including
battery glyph mode alone), mashups show the billing period and cost or credit,
battery level, and today's solar and net grid energy. Both half panes also
show today's home use.

## Active days and full history

A site counts at most one active day per site-local date across web, iOS and TRMNL. The web
dashboard counts a signed-in render of `/site/[id]` (every tab; sign-in and access screens don't
count), and the iOS app calls `POST /api/site/[id]/activity` when it comes to the foreground with the
site selected. A paired TRMNL display counts when it receives a fresh dashboard
and its installer has a verified email. QR screens, previews, failed polls, widgets,
Live Activities, `/power`, MCP and crons never count. Display activity can unlock
the offer but never opts the site in. A site with no
time zone is not counted. The first counted day also starts the solar layout scan when the site has
no scan row yet; an existing row is left alone. A failed count or scan start is logged as
`site.activity.failed` and never fails the page or the route. The route returns the full-history
access state (`{ version: 1, access }`). `GET /api/site/[id]/history/access` returns the same state without
counting anything: the dashboard's loading card polls it every 90 seconds while visible, shows the walk's
percent done (`progress`), and once the walk finishes shows a one-time notice (`completedAt`, 30-day window).
`POST /api/site/[id]/history/opt-in` opts an `available` site
into its full history (sets `history_opted_in_at` once, logs `site.history.opted-in`) and returns the
new state; any other state, or a retry, changes nothing. See
[`src/features/full-history/README.md`](src/features/full-history/README.md) and the
[design](../../docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md).

The site dashboard shows a full-history card below the solar setup banner: the offer when `available`
(dismissible on this device, `pwusage:full-history-offer-dismissed:<siteId>`), one status line while
`loading`, and nothing when `locked` or `covered`. Where the stored history runs out, one quiet line says
what is missing or becomes the Load action: the History day picker at the oldest stored day, the Savings
and Payback panels when coverage starts after the install date, and the Full History site settings entry
(which also gives the reason). The words live in `src/features/full-history/presentation/full-history-copy.ts`; the components
are in `src/features/full-history/components/`.

## Integration Tokens

Create an integration token under **Site Settings → Connections** to read the
current bill from a script or another app. Under **Apps & Data → Billing Integration Tokens**,
open **How do I use an integration token?** for request instructions. See [integration tokens](../../Authentication.md#integration-tokens)
for the endpoint, ETags, and data freshness.

## Remote MCP Server (OAuth 2.1)

Connect AI assistants to `POST /api/mcp` using OAuth 2.1 + PKCE (`S256`).
Discovery metadata is served at `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`, with DCR (`POST /api/oauth/register`),
CIMD, consent (`/oauth/authorize`), token exchange/rotation (`POST /api/oauth/token`),
revocation (`POST /api/oauth/revoke`), and Site Settings management under
**Connections** (`/api/oauth/grants`), which also lists integration tokens. See
[Remote MCP Server & OAuth 2.1](../../Authentication.md#remote-mcp-server--oauth-21).
Users find the server address and per-app setup steps on the public `/mcp` page
(linked from the footer and the Connections card).

## Emergency controls

The [operator guide](../../docs/operations/incident-response.md#emergency-controls) covers the admin dashboard, database fallback, audit history and independent pauses for registration, Tesla rate plan writes, AI apps, billing integrations, TRMNL and EV calendars.

Operators can [pause new Battery Saver starts](../../docs/battery-hold-monitor-operations.md#pause-new-battery-saver-starts) across web and iOS without a redeploy. Existing holds can still restore. The external health probe checks for [overdue restorations](../../docs/operations/observability.md#battery-saver-restoration-watchdog) independently of the restore job.

## Cron authorization

Existing schedules read the bearer credential from Vault at request time. Migrations install the schedules and destination only. Replaying the bootstrap no longer embeds a credential in SQL. This change leaves existing Vault values and historical records in place. Review earlier copies separately with authorization.

1. Use independent credentials for Dev and Production. Set up the GitHub environments `cron-dev` and `cron-production` with main-only deployment rules and approval for Production. Scope `DEV_CRON_SECRET` to the former and `PROD_CRON_SECRET` to the latter. The manual [provisioning workflow](../../.github/workflows/provision-cron.yml) pairs each with its own database connection. It checks the Dev marker and the exact restore endpoint before updating only `cron_secret`.
2. Coordinate each Vault change with the matching Vercel `CRON_SECRET` deployment. Rehearse Preview first. A mismatch returns 401 on all cron routes. Before Production, check for pending Battery Saver restorations and defer rotation while a hold needs recovery. Keep the previous working deployment and matching Vault configuration available for rollback.
3. For a new database, provision after bootstrap and before enabling dependent workloads. For rotation, dispatch **Provision cron authorization** on main for the intended target during the coordinated cutover. This writes Vault immediately. No routine push or PR runs it.
4. Check actual scheduled requests, unauthorized events and the existing Battery Saver watchdog. A gated job can succeed without sending a request. If authorization fails, restore the matching pair and verify recovery. Do not issue a Tesla command as a probe.

## Preview and local database maintenance

The labelled Preview workflow applies migrations from `main` before deployment. Run `npm run db:dev -- preview` or `npm run db:dev -- local` to inspect pending migrations.
See [target setup, apply and optional reset](../../docs/dev-database-copy.md#update-preview-or-local-dev)
before writing. Run `npm run test:dev-maintenance` to rehearse against disposable PostgreSQL.

## Production migrations

Web pushes and manual CI dispatches on `main` share one production queue.
Every release inspects the full ledger. **Manual dispatch can apply pending SQL.**
Pending versions require a successful private backup before application. CI checks
the ledger again before deployment. Only the two reviewed December gaps at the
customer deactivation version can use out-of-order application. Never mark a
version applied to bypass the gate.

A later docs or iOS push can leave a release running when the candidate is a
verified ancestor with identical web, shared Swift and release workflow inputs.
A changed release input or unverifiable ancestry blocks the older release.
Let any running migration finish. Confirm the newest web release succeeds.
If no replacement runs, the queue filled, or a release failed,
inspect the last backup and ledger outcome and dispatch CI on current `main`.
Do not retry an obsolete SHA. Drain pre-change runs before rollout and disable
independent production deployment paths that bypass this queue.

For rollback, revert application code on current `main` and retain the complete
migration inventory and release safeguards. Verify the previous app can use the
advanced schema and still honors emergency controls before release. Otherwise
ship a forward fix. The ledger rejects unknown versions and cannot establish
application compatibility.

### Branch protection (separate repository setting)

Require `Verify Migrations (Prod -> Dev)` and up-to-date branches before merging
to `main`. Prevent force pushes and bypasses. Ensure required checks run for all
protected changes, including iOS-only PRs currently excluded by CI path filters,
before enforcing this globally. The final PR check detects a changed base during
CI. Only server-side protection closes the window after it passes. After a parent
squash merge, retarget and update the child, regenerate any unpublished versions
that sort before the new tip, and run fresh checks against the new merge commit.

## Cron Jobs

[Site cron routes](src/app/api/cron/site-cron.ts) share authorization, a 50-second I/O deadline and lifecycle logging for history onboarding, tariff repricing, solar forecasts and utility estimates. Each route sets its work budget and selects the site fields included in completion logs.

Every schedule is a Supabase `pg_cron` + `pg_net` job created by a migration (search `db-migrations/` for `cron.schedule`) and authorized with `CRON_SECRET`. Most call the app only when their work queue has something due; pg_cron "succeeded" therefore means the gate ran, not that a request was sent: in `cron.job_run_details`, `return_message` is `1 row` when a request went out and `0 rows` when the gate held it. Outcomes are in Axiom (`route startswith '/api/cron/'`) and, for 6 hours, in `net._http_response`.

- **Calendar retention** (`/api/cron/calendar-retention`): every minute when trips have ended, return times have expired or legacy processed hashes remain. See [calendar retention](src/features/ev-calendar/README.md#retention).
- **User Status Check** (`/api/cron/check-users`): daily at 08:21 UTC, every run. Verifies Tesla Fleet API credentials for all users to ensure tokens are valid and active. Updates `last_checked_at` and `auth_status`. Accounts that are inactive or must reconnect Tesla are counted (`inactive`, `awaitingReconnect`) but not checked, since only a new login changes them. On a Dev-marked database only Preview with `SITE_MEMBERSHIP_ENABLED=true` checks connected accounts for Tesla membership changes. It skips status sweeps and dead-member and orphan cleanup. Beta uses a Dev-only schedule override on `check-users-trigger` (`21 */2 * * *` UTC). Each connected account with any shared home is checked every two hours, others once per UTC day. Tesla, email and passkey sign-ins check immediately regardless of schedule. Preview email and passkey sign-ins give Tesla lookups three seconds total and skip rate-limit retries. A failed product lookup leaves existing memberships in place for the next check. Recheck that override after cron reprovisioning.
- Energy history is compact day records written straight from Tesla (`CompactHistoryStore.writeDay`); there is no raw table or retention cron.
- **Battery Saver** (`/api/cron/restore-reserve`): every 5 minutes, called when a hold is active, a Live Activity needs work or a [reserve verification](../../docs/battery-hold-monitor-operations.md#verify-the-reported-reserve) is due. Checks each hold, then sends Live Activity updates (a no-op until the `APNS_*` variables are set). See [Live Activity delivery](../../docs/battery-hold-live-activity-delivery.md).
  Account deletion waits for confirmed reserve readback if it would remove the home or its last usable connection. Retrying deletion after exhausted checks schedules one more read. It does not repeat the reserve command. Historical holds from before readback tracking and superseded holds do not block deletion.
- **Gap heal** (`/api/cron/heal-gaps`): every 2 hours at :37. Re-fetches missing history days for sites used in the last 7 days.
- **History archive** (`/api/cron/archive-history`): hourly at :43, called only when `archive_history_due()` says so: a settled month still holds inline payloads, a re-login made given-up days refetchable, a tombstone is due, or `ArchiveHistorySchedule.next_run_at` has passed (the route sets it to the next slot after a pass with work, otherwise 23 hours later, so it still runs about once a day). Sweeps unreferenced R2 objects, refetches re-authorized days, heals then moves settled months of day records from Postgres into R2 (and rolls years up when enabled), then writes settled-year day files for client downloads; stops starting work at 40 s. A no-op unless `HISTORY_ARCHIVE_ENABLED=true` and the R2 variables are set. To run it by hand with exported env vars: `npx tsx scripts/archive-history.ts --site <id> [--rollup]` (ignores the enabled flag, 10-minute budget, prints the summary JSON).
- **History backfill** (`/api/cron/backfill-history`): every 10 minutes at :04, called only while a site with a usable Tesla connection is due. Walks each site's day records back to its first real data in budgeted slices (`SiteHistoryBackfill` keeps the cursor), records that first day in `Site.history_backfill_from`, and leaves moving them to R2 to the history archive. A no-op unless `HISTORY_BACKFILL_ENABLED=true` and the archive is enabled; it pauses while the database is over `HISTORY_BACKFILL_MAX_DB_MB` or 1,500 settled days wait to be archived. Design: [history back to install](../../docs/superpowers/specs/2026-12-01-history-to-install-backfill-design.md).
- **Tariff re-attribution** (`/api/cron/reattribute-tariffs`): every 5 minutes, called only while a re-attribution is pending or stalled.
- **Utility rate estimates** (`/api/cron/urdb-estimates`): every 10 minutes, called only while a site needs an estimate; at most five sites a run.
- **Run-history prune**: nightly at 03:41 UTC, deletes `cron.job_run_details` rows older than 7 days (SQL only, no route).

## Weekly egress check

`scripts/check-pg-stat-statements.ts` prints the top `pg_stat_statements` statements by
rows/total time from the dev database and is scheduled weekly (Sunday 07:00 UTC) by
`.github/workflows/egress-check.yml`. It is read-only and dev-only: it refuses production,
requires `DEV_DATABASE_URL`, and verifies the positive dev marker
(`pwusage_env.environment = 'dev'`) before reading anything. Run it by hand with:

```bash
DEV_DATABASE_URL=... npx tsx scripts/check-pg-stat-statements.ts [--top <n>] [--order rows|total_time|calls]
```

The report uses query IDs and aggregate metrics to keep SQL text out of logs and Discord. The weekly job also posts the report to the **#egress** Discord channel via the
`DISCORD_EGRESS_WEBHOOK_URL` repo secret (embed: OK/FAILED title, report as description,
truncated to Discord's embed limit). If the secret is unset the post is skipped with a
warning and the report only appears in the workflow log. The job fails (and GitHub emails
the failure) when the check exits non-zero, but the Discord post still runs.

The signal covers the dev copy; there is no production pg_stat_statements guarantee. A
Supabase egress alert at ~50% of tier is the remaining (infra) half of the signal.

## Getting Started

First, run the development server:

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) with your browser to see the result.

### Testing on a device

[`dev.sh`](../../dev.sh), at the top of the repo, serves a PR from your own Mac and database,
so pushes to beta and the Dev database cannot disturb it:

```bash
./dev.sh 574             # the web app, from the folder that has PR #574's branch
./dev.sh                 # this checkout
./dev.sh 574 --install   # also build the iOS app, install it on your iPhone and open it
./dev.sh 574 --xcode     # also open it in Xcode, for its debugger and console logs
./dev.sh 574 --restore   # a migration was edited after it ran: go back to before it
```

Coding agents run this for you: `/phone` in Claude Code or `$phone` in Codex
([`.agents/skills/phone`](../../.agents/skills/phone/SKILL.md)) runs `./dev.sh --install` for the checkout they work in.

It uses the folder that has the PR's branch checked out, uncommitted work included. It starts
Docker and the database, applies the folder's new migrations (after a snapshot), installs
dependencies and builds the shared core when needed, and serves the web app. Branches need this
support merged in.

`--install` and `--xcode` point the iOS app at your Mac and use your iPhone: the one paired with
it, or, if there are several, the one named by `SANDBOX_DEVICE` (name or UDID) in the settings
file.

- `--install` needs no Xcode window. It makes a Debug build, never Release (which talks to
  production), and replaces the PWUsage already on the phone. If the phone cannot be found,
  built for or installed on, the web app is still served and the reason is printed.
- `--xcode` sets Xcode to run on your phone (press Run). The first time, macOS asks whether your
  terminal may control Xcode; allow it.

The sandbox starts Docker S3Mock on `127.0.0.1:19190` and waits for the
`pwusage-history-local` bucket. Local history uses the `sandbox/` prefix. No R2
settings are needed. If S3Mock stops, restart it from the repository root with
`docker compose --env-file /dev/null -f compose.sandbox.yaml up -d s3mock`.
There is no fallback to Cloudflare.

Docker mounts the named volume `pwusage-sandbox-s3mock` at `/s3mockroot`.
All worktrees using the shared sandbox share this volume. It survives container
replacement and database resets. Database snapshots and restores do not include
archive files. Removing the volume can break existing archive references.

Scheduled jobs go nowhere in the sandbox. **A battery hold started there changes the real
Powerwall and is not restored automatically.**

#### One-time setup

1. Install Docker Desktop, the Supabase CLI, Tailscale (on the device too) and XcodeGen.
2. Create the database project: `supabase init` in `~/.pwusage-sandbox`, with `project_id`
   `pwusage-sandbox`. The migrations need Supabase's extensions, not a plain Postgres.
3. Tesla will not register a `ts.net` callback, so sign-in goes through a forwarder: a
   separate Vercel project on a registered domain whose only job is to redirect
   `/auth/tesla-callback`, query included, to your `ts.net` address.
4. Put the settings in `~/.pwusage-sandbox/env`. They override a folder's own `.env` files:

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
DEV_PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net   # the address the device opens
NEXT_PUBLIC_APP_URL=https://<forwarder domain>          # what Tesla redirects to
DEV_TESLA_CLIENT_ID=
DEV_TESLA_CLIENT_SECRET=
TOKEN_ENCRYPTION_KEYS=local:<openssl rand -base64 32>
TOKEN_FINGERPRINT_KEY=<openssl rand -base64 32>
DEV_DATABASE_URL=                                       # only for copying data
```

`DEV_PUBLIC_ORIGIN` is ignored in production. Without it, live reload and
cookie-authenticated writes are refused on that address.

#### Your data

After signing in once, copy your own sites from Dev, from `cmd/next-app`:

```bash
npm run sandbox:seed               # first copy
npm run sandbox:seed -- --replace  # again, discarding sandbox changes to those sites
```

The seed reads your sites from the hosted Dev database and preserves the local sign-in.
For days stored externally, first stage an authorized copy in the local S3Mock bucket
at `seed/<source-bucket>/<original-object-key>`. A missing copy stops the import.
The seed command never downloads from R2.


Solar Health and Savings replay tests use the same JSON fixtures as the native
PWUsageCore tests. The Savings bridge uses the mobile history route's five-minute
slot rounding and the effective-dated tariff timeline. The Solar Health bridge
accepts the shared layout, history samples and historical precipitation flags.
See [Oakridge parity evidence](../../task.md#oakridge-matched-input-replay) for
the initial Dev comparison.


## Live header and the web SiteStore

Every `/site/[id]` view shares one client `SiteStore` per home
(`src/features/site-state/`). The `/site/[id]` layout reads the home's settings and
current tariffs (Vercel Data Cache), yesterday's and today's day records, today's
refresh etag, the completed-days cycle balances and the stored live reading, after
`verifySiteAccess`, without calling Tesla. That read streams in behind the page and
hydrates the store (memoized with React `cache()` so `/site/[id]/live` shares the
same server read), so switching tabs or opening Live reuses it.

While the header strip or `/site/[id]/live` is visible, the store polls
`GET /api/site/[id]/power?cached=1` every minute and refreshes today every 5 minutes
(and immediately on site-local midnight rollover, without `force: true`) through
`POST /api/site/[id]/days/today/refresh` with `knownEtag`, so an unchanged check
reads no payload. It pauses while the tab is hidden. The 24-hour sparklines, the
active rate period, the active-period headroom glyph, and `/site/[id]/live`'s today
totals, chart rows, by-period table, stale-reading fallback, and Sankey diagrams
are derived in the browser from those records, the tariffs and `sankeyRenderer`.
`LiveDetailClient` seeds `billSummary` from `readCurrentBilling` on SSR and
revalidates `GET /api/site/[id]/bill-summary` when `todayEtag` moves, the active
period changes, the day or billing cycle rolls over, or tab visibility is regained;
Smart Shift and Estimated Bill remain server-evaluated because `pwusage-core.wasm`
runs on `node:wasi` and month-so-far billing stays server-authoritative. The headroom
is unknown after the home's day rolls over until the next server render. DataSyncer's
today check goes through the same store and request. The Products cards poll
the same cached `/power` reading and derive the rate period from each home's
tariffs.

The legacy `GET /api/site/[id]/live` route is gone: iOS, the widgets and the web all read
`/power`, `/days/today/refresh`, `/tariffs` and `/bill-summary` instead.

## Day records (`/api/site/[id]/days`)

`GET` serves a site's stored 5-minute day records (`from`/`to`, or a `changedSince` sync) and never
calls Tesla; `POST` fills missing days from Tesla. Calendar reads (no `changedSince`) carry a strong
`ETag` built from row metadata only (each day's revision, payload checksum, status, fetch time and
`final`, plus the site, time zone, range and `nextFrom`), so a matching `If-None-Match` answers `304`
without reading a payload from Postgres or R2. A range whose days are all `final`, with none missing
and none today, is `private, max-age=86400`; any other range is `private, no-cache` (revalidate every
use). Both send `Vary: Cookie`. `changedSince` syncs, fills and errors stay `private, no-store`. A
response whose payload read disagrees with its version read (a day rewritten in between) is sent
`no-store` without an ETag. `request.completed` logs a 304 with `notModified: true`.

Fills reach at most `FULL_HISTORY_FREE_FILL_DAYS` (365) days back for every member with site access.
A fill whose Tesla import would start earlier than that answers `403 FULL_HISTORY_NOT_ENABLED` until
the site opts in (`isFullHistoryEnabled`: `Site.history_opted_in_at` set, or a `SiteHistoryBackfill`
row exists). The refusal is checked before any Tesla client or import lock. The web sync
([history sync](src/features/history/data-sync-client.ts)) treats it as a quiet skip: no error status and no retry. The refused slice's
days inside the free year are sent on their own, the run goes on to its other slices, and once the gate
is known it no longer sends slices wholly before the free year. Slices wholly before the history start never reach Tesla and are never refused.

Why a day: a final day is rewritten only by an admin re-import or the archive cron's re-auth refetch
of a given-up day. Tariff re-attribution and the R2 roll-up keep the samples and fetch time, so the
JSON is unchanged (re-attribution still mints a new revision, which only costs one full response).
The web History page prefetches the neighbouring dates once a date loads and revalidates
(`cache: 'no-cache'`) whenever its own sync changes days. iOS keeps its authenticated session's URL
cache off and syncs with `changedSince`, so it doesn't use these headers.

## Solar analysis snapshots

`GET /api/site/[id]/solar-analysis` authorizes the site member and returns the
last stored Solar Health, Savings and Payback result, or a null snapshot while
the first refresh is pending. The response carries the original computation
time, history span, weather coverage, and missing prerequisites. A read renews
site demand at most once an hour. Interactive requests never load archive
payloads or call Open-Meteo.

The `solar-analysis-trigger` database schedule calls the authenticated cron
every ten minutes when a requested site is due. Each invocation claims one
site with a bounded lease. The worker checks the archive revisions and status,
site-local day, site billing settings, rate plans, repricing status, battery
metadata, System Costs, and location and layout. Model changes bump
`MODEL_VERSION`. The worker compares the inputs again before publishing and
rejects a write from an expired or replaced lease. An unchanged revision
preserves the original result and computation time.

A refresh reads days a site-local year at a time, and only for years with work to do: a settled
year with a matching year day file comes from R2 in one GET, other years from Postgres and R2 (no
data cache). Solar Health caches each year (`health_years`) and Savings each billing cycle
(`savings_cycles`, read only when the revision changed), keyed by per-month row digests, the pricing
inputs and, for Savings, the simulated battery state entering the cycle. The worker schedules work
against a 25 s budget (`SOLAR_ANALYSIS_WORK_BUDGET_MS`). It saves unfinished work without publishing a
partial result. The site becomes eligible again after 10 s and resumes on a later cron tick. See
[the design](../../docs/superpowers/specs/2026-12-01-solar-analysis-checkpoints-design.md).
Historical precipitation covers
the model's dates through seven days ago and extends by one missing range per
refresh. Weather failures retain the matching cached range and retry after
15 minutes. This worker makes no operational forecast requests.

On the web, Solar System shows Panel Health, lifetime Savings, Payback, and
System Costs. The current Bill shows the billing cycle scenario comparison.
Both views read the stored snapshot and show its computation time. The System
Costs editor loads the existing site costs on demand and saves through the
site System Costs API.

### Shared Smart Shift rules

After changing the Core job catalog, rebuild with `bash scripts/build-pwusage-core-wasm.sh`
and run `node --import tsx scripts/generate-job-metadata.ts` here. The checked-in snapshot lets
the browser render forms without downloading the server's WASI module. Vitest compares it to
the real bridge. Web retains its starter list order and initial field labels.

Run `bash scripts/build-embedded-rules.sh` with the pinned Swift toolchain after editing the
numeric rules. It builds small, synchronous, import-free WASM modules from Core and records
each source digest alongside the bytes. Commit the generated JSON with the Swift changes.

Battery Saver uses the same Core reserve decision in the Web controls and before issuing a
command. Missing or invalid charge readings disable starts without blocking restoration.
Vitest checks each embedded rules module against a 4 KiB raw budget and rejects runtime imports.
