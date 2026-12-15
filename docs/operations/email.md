# Email (Resend)

Outbound email for sign-in codes, email change confirmations, passkey registration alerts, and occasional announcements. Code: `cmd/next-app/src/lib/email/`.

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

Everything goes through `logEvent`. Logs carry `category` and outcome only. Addresses, subjects and bodies are never logged.

Never set `RESEND_DEBUG` on Vercel or in shared environments: the SDK then logs request details, including the recipient and the message (sign-in codes).
