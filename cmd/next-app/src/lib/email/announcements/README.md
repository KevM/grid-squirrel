# Announcement emails

To write an email for many people, add a Markdown file to [`emails/`](../../../../emails/README.md). [The Markdown builder](markdown-email.ts) turns it into the content for a Resend broadcast. Nothing here sends one yet. The typed notices below are for messages with personal details, such as a Home name, which are always treated as plain text. Both use [the same layout](email-layout.ts).

Start with [the five sample messages](examples.ts) and [the shared renderer](notice-email.ts).
The examples contain fictional details and example.org links. Keep them reusable and free of real addresses, invitation tokens and customer data.

| Message type | Use it for | Frankie |
| --- | --- | --- |
| `site_announcement` | Product news and feature launches | Megaphone |
| `home_admin` | A specific home needs attention | Envelope |
| `home_invitation` | A member invited someone to a home | Envelope |
| `maintenance` | Planned interruptions with a time zone and expected impact | Envelope |
| `service_restored` | Recovery, including any remaining action | Envelope |

## Preview without sending

Run from `cmd/next-app`.

```sh
npx tsx scripts/preview-notices.ts
```

The printed temporary folder contains an HTML and a plain-text file for each sample and each Markdown email. Open the HTML locally to see the [Frankie banners](../../../assets/brand/frankie/README.md). Each JPEG is 1200 × 300 and displays at up to 600 × 150. The preview files reference local artwork.

## Send a simulated test

Only send to the recipient explicitly requested for this test. With the sending-only key and non-production allowlist configured per the [email runbook](../../../../../../docs/operations/email.md), replace the example address and choose one type from the table.

```sh
npx tsx scripts/send-test-notice.ts home_invitation tester@example.com
```

To test a Markdown email, use its file name without `.md`, such as `legacy-other`. Its links open the live site, except the unsubscribe link, which is a sample. Tests come from the usual Grid Squirrel sender, not the file's `sender` name.

Each invocation sends one example to one address. Repeat for each requested type. The [test builder](test-notice.ts) adds `[TEST]`, marks both parts as a test and embeds the JPEG so the image works before deployment. The command refuses production and uses the app's allowlist. A suppressed send never reached Resend.

A successful command prints the provider ID. Check the matching `email.delivery.delivered` event in Axiom using `['data']['resendId']` before reporting delivery. If a send times out, check the provider before retrying to avoid duplicates.

## Prepare a real announcement

1. Copy the closest example into a separate draft. Follow the [voice guide](../../../../../../docs/voice-and-terms.md). Confirm the subject, preview, facts, dates, time zone and who needs to act. Remove the button when no action is needed.
2. Pass the configured HTTPS app origin and draft to `buildNoticeEmail`. Use plain text for copy and an app path for the button. Use the returned `subject`, `html` and `text`. Verify the hosted banner loads without signing in and check the destination before sending.
3. Confirm the intended audience and authorization. For product news, use subscribed contacts and a recipient-specific unsubscribe URL or the broadcast provider's unsubscribe footer. For Home Admin notices verify the role for that home. For invitations use a real invitation issued for that recipient and its actual expiry.
4. Review the rendered draft before delivery. The test command sends one test to one address. This folder does not issue invitations, select audiences or send broadcasts.
