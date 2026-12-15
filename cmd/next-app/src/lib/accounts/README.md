# Accounts (`src/lib/accounts`)

Server-side pieces of emailed sign-in and email change. The sign-in flow and its rules are in
[`Authentication.md`](../../../../../Authentication.md).

- `email-challenge-secrets.ts`: draws the link token (32 random bytes, base64url) and the six-digit
  code, and computes the keyed hash (HMAC-SHA256 of `<challengeId>:<secret>`, keyed with `AUTH_SECRET`)
  that is stored in place of either secret.
- `email-challenge-repo.ts`: creates and consumes `"EmailChallenge"` rows. A consume is one conditional
  `UPDATE`, so a challenge can be used once even when two requests race. Five wrong codes end it.
  Creating a challenge also deletes challenges and `"AuthRateLimit"` rows older than a day.
  An optional `expectedPurpose` is part of the `WHERE`: a challenge of the other purpose reads as
  `unknown` and is left untouched, so the sign-in route cannot burn an email-change challenge or the reverse.
- `parse-challenge-proof.ts`: reads `{ challengeId, code? | token? }` from a verify request body; shared by
  `/api/auth/email/verify` and `/api/account/email/verify`.

- `sign-in-email.ts`: builds the sign-in or confirmation email (subject, plain text with the code
  sentence first and the `@<host> #<code>` autofill line last, and matching HTML) and the notice sent to
  the old address on an email change. The notice never names the new address.
- `accounts-flag.ts`: `accountsSignInEnabled()`, true only when `ACCOUNTS_SIGN_IN` is `on`; read on every call.
  When off, `/api/auth/email/*` answer 404.
- `email-sign-in-service.ts`: `startEmailChallenge` validates the address, checks the per-IP and then
  per-address send limits (IP first, so one IP cannot spend a victim address's budget past its own
  quota), creates the challenge and sends the email. A suppressed or failed send still reports
  `sent`. An email-change link carries `&p=change`.

The table is defined in `cmd/next-app/db-migrations/20261214191107_email_sign_in_challenge.sql`
and has RLS enabled with no policy, so only `service_role` can reach it.
