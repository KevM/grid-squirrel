# Battery Saver

- The Live page uses `components/BatteryHoldCard.tsx`. Settings uses `components/BatterySaverQuickLink.tsx`. Both share the [continue URL builder](../../lib/continue-logic.ts) with TRMNL.
- `domain/battery-hold-rules.ts` plans reserve levels. Detection evaluates samples and monitoring builds snapshots. These modules accept values and perform no I/O.
- Start and restore through `server/battery-hold-service.ts`. The [restore workflow](server/restore-battery.ts) owns the hold lease, pending command reconciliation and guarded retries. [Reserve access](server/reserve-access.ts) shares read failover, reserve validation and permission tracking with starts and verification. The monitor and cron services coordinate scheduled work. [Restore policy](domain/restore-policy.ts) sets the retry delay for preflight and storage. [Reserve checks](server/reserve-checks.ts) own verification claims and supersession. Keep reserve readback in `server/battery-reserve-verification.ts`.
- [Start claims](server/start-claims.ts) own lease acquisition, dispatch authorization and release. [Hardware identity](server/start-claim-key.ts) defines the shared SQL key used by the claim, hold lookup, account guard and orphan purge. Preserve the site fallback used by the database trigger.
- [Hold records](server/hold-records.ts) share site and hardware lookup rules. [Member access](server/hold-members.ts) owns restore candidates and permissions. [Processing leases](server/hold-lease.ts) guard restore attempts and [completion](server/finish-hold.ts) checks ownership again before changing status.
- Account and membership transactions use `server/battery-saver-guard.ts` to lock sites before changing access. Keep locks and writes on the same client.
- [Activity access](server/activity-access.ts) gates registration and dispatch. [Snapshots](server/activity-snapshots.ts) advance desired state and handle expiry. [Delivery claims](server/activity-delivery-claims.ts) protect retries, invalidation and completion by worker and version. The APNs adapter owns transport.

Run `npm run test:hold:postgres` from the web app for transaction, cron and delivery coverage.
