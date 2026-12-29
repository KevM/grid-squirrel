import './bootstrap-env';
import { buildTestNotice } from '../src/lib/email/announcements/test-notice';
import { sendEmail } from '../src/lib/email/send-email';

async function main() {
    const [kind, to] = process.argv.slice(2);
    if (process.argv.length !== 4 || process.env.VERCEL_ENV === 'production') {
        throw new Error('Run outside production with one notice type and one recipient');
    }
    const result = await sendEmail(buildTestNotice(kind, to));
    console.log(result.status === 'sent' ? `sent ${result.id}` : result.status);
    if (result.status !== 'sent') process.exitCode = 1;
}

main().catch(() => {
    console.error('Test failed. Check the type, recipient, working directory and non-production environment.');
    process.exitCode = 1;
});
