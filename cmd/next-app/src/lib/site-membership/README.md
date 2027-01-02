# Site membership

[Login reconciliation](../site-membership-service.ts) fetches Tesla data before taking database locks. [Discovery](discovery.ts) resolves listed aliases, paused identities and missing hardware. Battery Saver can use discovery directly.

[Hardware](hardware.ts) owns the candidate query and identity comparison. [Commit](commit-decision.ts) checks that snapshot under the hardware lock and again after acquiring the join locks. Preserve both checks and use the transaction client for both. A changed membership means the caller must retry with fresh evidence.

[Daily scheduling](../site-membership-daily.ts), [connection replacement](../site-membership-lifecycle.ts) and [expiry](../site-membership-expiry.ts) share Tesla account eligibility. Run `bash scripts/test-site-membership.sh` from the web app for database coverage.
