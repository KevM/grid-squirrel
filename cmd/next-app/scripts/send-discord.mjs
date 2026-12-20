// Only the manual test path may run outside a main-branch Actions job.
import { readFileSync } from 'node:fs';

try {
    const manual = process.argv.length === 3 && process.argv[2] === '--test';
    if (!manual && (process.argv.length !== 2 || process.env.GITHUB_ACTIONS !== 'true'
        || process.env.GITHUB_REF !== 'refs/heads/main')) throw new Error();
    const url = new URL(manual ? process.env.DISCORD_TEST_WEBHOOK : process.env.DISCORD_WEBHOOK);
    if (url.origin !== 'https://discord.com' || !url.pathname.startsWith('/api/webhooks/')) throw new Error();
    const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: readFileSync(0),
        signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error();
} catch {
    console.error('Discord notification failed. Check the workflow and webhook configuration.');
    process.exitCode = 1;
}
