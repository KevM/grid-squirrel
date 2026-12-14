/**
 * Sends one test email through the production email path (Resend, sender Grid Squirrel).
 *
 *   npx tsx scripts/send-test-email.ts <to>
 *
 * Needs RESEND_API_KEY (sending-only key) for the send to leave. Outside production
 * (VERCEL_ENV is not `production`), the address must also be listed in EMAIL_ALLOWLIST
 * (comma-separated), or the send is suppressed. Local runs have neither variable, so they
 * print `suppressed` and exit 1 by design: the Dev database holds real user emails.
 *
 * Prints only the result status (and retryAfter for quota_exceeded), never the address or the
 * body. Exits 0 only when the status is `sent`. The send log line from sendEmail is printed too.
 */
import './bootstrap-env';
import { sendEmail } from '../src/lib/email/send-email';

async function main(): Promise<number> {
    const to = process.argv[2];
    if (!to) {
        console.error('Usage: npx tsx scripts/send-test-email.ts <to>');
        return 1;
    }

    const result = await sendEmail({
        to,
        category: 'test',
        subject: 'Grid Squirrel test email',
        text: 'This is a test email from Grid Squirrel. If you received it, sending works.',
        html: '<p>This is a test email from Grid Squirrel. If you received it, sending works.</p>',
    });

    if (result.status === 'quota_exceeded') {
        console.log(`quota_exceeded retryAfter=${result.retryAfter.toISOString()}`);
    } else {
        console.log(result.status);
    }
    return result.status === 'sent' ? 0 : 1;
}

main()
    .then((code) => {
        process.exitCode = code;
    })
    .catch((error: unknown) => {
        const name = error instanceof Error ? error.name : 'UnknownError';
        console.error(`send-test-email failed: ${name}`);
        process.exitCode = 1;
    });
