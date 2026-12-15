# Email (Resend)

Outbound email for sign-in codes, email change confirmations, and occasional announcements. Code: `cmd/next-app/src/lib/email/`.

## Sender

- From: `Grid Squirrel <hello@mail.gridsquirrel.app>`
- Reply-to: `support@gridsquirrel.app`

## Environment variables

| Variable | Set in | Notes |
| --- | --- | --- |
| `RESEND_API_KEY` | Vercel Production and Preview | Sending-only, domain-restricted key. The only Resend key on Vercel. A full-access key never goes on Vercel. |
| `RESEND_WEBHOOK_SECRET` | Vercel Production only | Signing secret of the Resend webhook below. Beta sends too little to need one. Unset means the endpoint answers 503, so Resend retries. |
| `EMAIL_ALLOWLIST` | Vercel Preview, local `.env` | Comma-separated addresses. Non-production only. |

Production is `VERCEL_ENV === 'production'`. Beta runs as `preview`. Local and CI have no `VERCEL_ENV`, so they count as non-production.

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
