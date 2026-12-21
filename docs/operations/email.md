# Email (Resend)

Outbound email for sign-in codes, email change confirmations, passkey registration alerts, support access notices and occasional announcements. Code: `cmd/next-app/src/lib/email/`.

## Sender

- From: `Grid Squirrel <hello@mail.gridsquirrel.app>`
- Reply-to: `support@gridsquirrel.app`

## Environment variables

| Variable | Set in | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | Vercel Production and Preview | Canonical HTTPS origin for that deployment. Missing or invalid values cause account email requests to return 503. |
| `RESEND_API_KEY` | Vercel Production and Preview | Sending-only, domain-restricted key. The only Resend key on Vercel. A full-access key never goes on Vercel. |
| `RESEND_WEBHOOK_SECRET` | Vercel Production only | Signing secret of the Resend webhook below. Beta sends too little to need one. Unset means the endpoint answers 503, so Resend retries. |
| `RESEND_FULL_ACCESS_KEY` | GitHub Actions secret only | Full-access key for the contact sync. Never on Vercel. |
| `RESEND_SEGMENT_ID` | GitHub Actions secret only | Id of the "Grid Squirrel users" segment the sync fills. |
| `EMAIL_ALLOWLIST` | Vercel Preview, local `.env` | Comma-separated addresses. Non-production only. |

Production is `VERCEL_ENV === 'production'`. Beta runs as `preview`. Local and CI have no `VERCEL_ENV`, so they count as non-production.

## Sign-in email

`src/lib/accounts/sign-in-email.ts` builds the sign-in and email-change messages (flow: `Authentication.md`
"Emailed sign-in and passkeys"). The subject is `Your Grid Squirrel sign-in code is 123456` (or
`confirmation code`). The plain text opens with the same sentence, then the instruction and link, the 15-minute
expiry line, and closes with `@<host> #<code>`, the format Apple Mail and Safari read for one-time-code
autofill. The HTML repeats those lines as paragraphs. The notice to the old address after a change never
names the new address. Codes are not logged; see "Logging".

## Contact sync

A daily GitHub workflow (`.github/workflows/sync-resend-contacts.yml`, 10:17 UTC, also runnable by hand) runs
`scripts/sync-resend-contacts.ts`. It reads confirmed addresses of active accounts from the production
database and makes the "Grid Squirrel users" segment match: new addresses are added, and a contact whose
account is gone is deleted, even if it had unsubscribed (a deleted account leaves nothing behind). A contact
that stays is never touched, so its unsubscribed state is kept. It prints counts (`added`, `removed`,
`kept`, `failed`) and reports the operation and error code for failed contacts. Addresses and provider messages stay out of the log. Needs the `RESEND_FULL_ACCESS_KEY`, `RESEND_SEGMENT_ID` and `DATABASE_URL` secrets. Logic and
tests: `src/lib/email/contact-sync.ts`.

The sync spaces Resend calls at least 550 ms apart to leave capacity for sign-in emails. On
`rate_limit_exceeded` it retries the same request twice, waiting one then two seconds or the longer
`Retry-After` delay. For addresses missing from the segment, it looks up the contact first. Existing
contacts join by ID and keep their subscription settings. Only a missing contact is created.

If either Resend secret is missing, the workflow prints a notice and exits successfully without syncing.
Once both are set, a missing `DATABASE_URL` fails the run. If the segment has more than 10 contacts and
the sync would delete more than half, it fails before making any changes. Check the
[workflow error and counts](observability.md#contact-sync) before retrying.

## Why non-production uses an allowlist

The Dev database holds real user emails. Outside production, `sendEmail` sends only to addresses in `EMAIL_ALLOWLIST`. Anything else is logged as `email.send.suppressed` and dropped, with no call to Resend.

## Limits

Resend free plan: 100 transactional emails per UTC day and 3,000 per month.

- `quota_exceeded` with a `daily_quota_exceeded` error: the daily quota resets at midnight UTC. `retryAfter` is that time.
- `quota_exceeded` with a `monthly_quota_exceeded` error: the monthly quota resets at the start of the next UTC month.

Quota results are logged as `email.send.quota-exceeded`. Callers should show a retry time, not a generic failure.

### Shared production and beta capacity

The [daily Axiom query](heartbeat-and-email-cap.apl#L13) counts production sends only.
The [sharedQuota evaluator](../../cmd/next-app/src/lib/email/shared-quota.ts) is offline
until an owner wires in aggregate usage and routes its warnings. It does not change
send permissions, retry behavior, or the three existing monitors.

Use one complete snapshot per evaluation. Set `asOfMs` to the observation time in Unix
milliseconds. Each count pair contains UTC day-to-date and month-to-date totals through
that same instant. Choose one source per snapshot.

- Prefer `source: 'provider'` with one account-wide `total`. Include every sender sharing the allowance.
- For `source: 'split'`, supply disjoint `production`, `beta` and `other` totals. Use explicit
  zeroes only for verified zero usage. If any source is missing, delayed or overlaps,
  pass `null`. Keep databases isolated and exchange only aggregate counts.

Count each unique accepted message once upstream. A throttled attempt followed by acceptance
uses one message. A new accepted user resend uses another. Exclude locally suppressed sends,
rejected attempts and delivery events. Replace snapshots on refresh. Never add observations
from successive polls or add local counts to a provider total.

For example, 75 production and 5 beta sends with no other sends reach the daily warning.
The evaluator returns `warn: true` at 80 daily or 2,400 monthly, and marks each window
exhausted at its limit. Missing, invalid, future, previous UTC day or over 15-minute-old
snapshots return `unknown` with a warning and no headroom estimate. Hold pilot expansion
until fresh totals confirm capacity.

Before rollout, the owner must verify plan limits and counting rules, select a trusted
aggregate source, and arrange checks more often than every 15 minutes and after UTC
rollover. Route warnings and missed checks through an independent channel. Rehearse
warning, exhaustion, stale input and recovery with synthetic counts before relying on it.

### Capacity rehearsal and decision

Run from the repository root with Node 24+ in a clean shell. No installation or app
startup is needed. The VM runs sender configuration, sign-in, support grant and
audit logic and delivery event handling with a fake SDK, database and logger. The forecast uses the app evaluator. The independent
sink is a drill fixture only. No provider, webhook signature, UI or real route is tested.

```sh
env -i PATH=/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin HOME=/var/empty node --experimental-vm-modules --test docs/operations/email-rehearsal.test.mjs
```

For each remaining UTC window add expected first sends, accepted resends, account
notices, beta and other traffic to current usage. Include today's forecast once
in the month. Separately check peak request rate including rejected retries.
Use an upper estimate covering the invitation burst. Record assumptions and
remaining counts privately. Budget the approved sign-in and
[support routing test](incident-response.md#support-rehearsal) before sending. Include support
replies if they share the allowance. When refreshing the snapshot, move accepted
test sends out of remaining demand once included in usage. Keep uncertain sends
in the forecast until reconciled. Example drill with 60 daily and 2,150 monthly used:

| Remaining demand today / month | Projected remaining today / month | Decision |
| --- | --- | --- |
| 12 first sends + 3 resends + 4 other / 249 total | 21 / 601 | Below warnings, continue checks |
| 20 / 249 | 20 / 601 | HOLD daily warning |
| 19 / 250 | 21 / 600 | HOLD monthly warning |
| 40 / 850 | 0 / 0 | HOLD both exhausted |

Use both warning thresholds as conservative rehearsal limits pending owner
approval. On warning, missing poll or exhaustion, freeze invitations and notify
operations independently of mail. Reduce cohort or defer discretionary sends.
Escalate widespread lockout under [triage](incident-response.md#triage).
A daily reset cannot clear a monthly warning. Require a fresh forecast below both
thresholds, restored delivery and acknowledged recovery before recommending GO.

Inject a throttle then acceptance and require one 1.1-second wait and one accepted
message. Repeat the throttle and require failure after two attempts. Suppression
and failure both return generic sign-in feedback. Quota rejection must stop
immediately with the correct UTC retry time. Inject a bounce after acceptance,
confirm separate delivery failure and retain the acceptance count. Investigate
delivery privately without repeated resends. Exercise a missed poll and both
resets with the mail route unavailable.

For [support access](../../cmd/next-app/src/lib/support-access/README.md),
check the granting member as recipient and the support mailbox as Reply-To.
Suppression, quota rejection, timeout and persistent throttling must block
activation. An accepted notice can still bounce after activation. The delivery
handler only logs the outcome. It cannot revoke access or prove receipt.
A start email alone also cannot prove activation. Check current grants separately.

**Owner checks remain open.** With separate approval confirm actual plan and
burst limits, sender verification, SPF and DKIM results and DMARC alignment on
an allowlisted test message. Time inbox arrival, sign-in and verified webhook
receipt. Verify the active webhook destination through cutover. Test primary
and backup warning and clear receipt on an independent route with synthetic
signals. Keep the three Axiom monitors. Never force live throttling or exhaustion.

## Test send

From `cmd/next-app`:

```sh
npx tsx scripts/send-test-email.ts tester@example.com
```

Prints the result status (`sent`, `suppressed`, `quota_exceeded` with `retryAfter`, or `failed`). Exits 0 only on `sent`.

Locally it prints `suppressed` and exits 1, because local has no `RESEND_API_KEY` and no allowlist. That is expected. To send from beta, run it with beta's env and the address in `EMAIL_ALLOWLIST`.

## Delivery webhook

`email.send.sent` only means Resend accepted a message. Delivery outcomes arrive at `https://<production origin>/api/webhooks/resend`, which verifies the Resend (Svix) signature and logs `email.delivery.*`.

Subscribe the webhook to these six events (`LOGGED_DELIVERY_TYPES`): `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.failed`, `email.suppressed`. Other events are accepted and ignored. Before the body is read, a `svix-timestamp` more than 5 minutes off is 400 and a body over 64 KB is 413; bad signatures are 400. All three log `email.webhook.rejected` with `reason` (`headers`, `timestamp`, `size` or `signature`). A missing secret is 503 (`email.webhook.unconfigured`). Monitors: `docs/operations/observability.md`.

`sendEmail` aborts a Resend call that has not answered in 8 seconds (`email.send.failed`, `errorName: timeout`), and refuses a `to` or `subject` containing a line break (`errorName: invalid_header`); both return `failed`.

## Logging

Everything goes through `logEvent`. Send and delivery events can include category, provider message ID, error name and bounce classification. Addresses, subjects and bodies are never logged.

Never set `RESEND_DEBUG` on Vercel or in shared environments: the SDK then logs request details, including the recipient and the message (sign-in codes).
