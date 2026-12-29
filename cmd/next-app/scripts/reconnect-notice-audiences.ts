/**
 * Counts who gets each reconnect notice, and with `upload` puts them in two Resend segments.
 *
 *   npx tsx scripts/reconnect-notice-audiences.ts [dry-run|upload]
 *
 * Run by .github/workflows/reconnect-notice-audiences.yml; see docs/operations/email.md. Needs `unzip`,
 * DATABASE_URL, BACKUP_BLOB_READ_WRITE_TOKEN and RESEND_FULL_ACCESS_KEY. An upload also needs APPROVED_TRMNL
 * and APPROVED_OTHER, the counts from the approved dry run.
 *
 * Never sends email. Prints counts and error codes, never an address or account id.
 */
import './bootstrap-env';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { get } from '@vercel/blob';
import { Resend } from 'resend';
import { pool } from '../src/lib/db';
import { ContactRequestError } from '../src/lib/email/contact-sync';
import {
    assertApproved, AudienceError, AUDIENCES, audienceContacts, EXCLUSIONS, planAudiences, readBackupAccounts,
    RETIRED_ACCOUNTS_SQL, type RetiredAccount,
} from '../src/lib/email/reconnect-audiences';

// The last backup before the cutover on 2026-12-29 at 04:10 UTC. Daily retention removes it about two weeks later.
const BACKUP = 'db-backup/daily/backup-daily-2026-12-28_20-10-31.zip';

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new AudienceError(`Missing ${name}`);
    return value;
}

async function backupAccounts(token: string) {
    const dir = await mkdtemp(join(tmpdir(), 'reconnect-'));
    try {
        const file = join(dir, 'backup.zip');
        const blob = await get(BACKUP, { access: 'private', token }).catch(() => null);
        if (blob?.statusCode !== 200) throw new AudienceError('The backup from before the cutover is unavailable');
        await pipeline(Readable.fromWeb(blob.stream as ReadableStream), createWriteStream(file, { mode: 0o600 }));
        const unzip = spawn('unzip', ['-p', file, 'data.sql'], { stdio: ['ignore', 'pipe', 'ignore'] });
        try {
            const [accounts, [code]] = await Promise.all([
                readBackupAccounts(createInterface({ input: unzip.stdout })), once(unzip, 'close'),
            ]);
            if (code !== 0) throw new AudienceError('The backup could not be unpacked');
            return accounts;
        } finally {
            unzip.kill();
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function retiredAccounts(): Promise<RetiredAccount[]> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        const { rows } = await client.query<RetiredAccount>(RETIRED_ACCOUNTS_SQL);
        await client.query('COMMIT');
        return rows;
    } finally {
        client.release();
    }
}

async function main(mode = 'dry-run'): Promise<number> {
    if (mode !== 'dry-run' && mode !== 'upload') throw new AudienceError('The mode is dry-run or upload');
    const token = required('BACKUP_BLOB_READ_WRITE_TOKEN');
    required('DATABASE_URL');
    const contacts = audienceContacts(new Resend(required('RESEND_FULL_ACCESS_KEY')));

    const [backup, unsubscribed] = await Promise.all([backupAccounts(token), contacts.unsubscribed()]);
    // Read last, so someone who has just returned is left out.
    const retired = await retiredAccounts();
    const plan = planAudiences(retired, backup, unsubscribed);

    console.log(`retired=${retired.length} ${EXCLUSIONS.map(e => `${e}=${plan.excluded[e]}`).join(' ')}`);
    for (const audience of AUDIENCES) console.log(`${audience}: recipients=${plan.recipients[audience].length}`);
    if (mode === 'dry-run') {
        console.log('Dry run. Nothing was uploaded or sent.');
        return 0;
    }

    assertApproved(plan, { trmnl: process.env.APPROVED_TRMNL, other: process.env.APPROVED_OTHER });
    const results = await contacts.fillSegments(plan.recipients);
    let failed = 0;
    for (const audience of AUDIENCES) {
        const r = results[audience];
        failed += r.failed;
        console.log(`${audience}: added=${r.added} removed=${r.removed} kept=${r.kept} failed=${r.failed}`);
    }
    console.log('Nothing was sent.');
    return failed > 0 ? 1 : 0;
}

async function run(): Promise<void> {
    try {
        process.exitCode = await main(process.argv[2]);
    } catch (error: unknown) {
        // Other errors can quote an address or a query, so only their type is printed.
        const safe = error instanceof AudienceError || error instanceof ContactRequestError;
        console.error(`::error::reconnect-notice-audiences: ${safe ? error.message : error instanceof Error ? error.name : 'UnknownError'}`);
        process.exitCode = 1;
    } finally {
        try {
            await pool.end();
        } catch {
            // Nothing to close when the pool was never created.
        }
    }
}

export const finished = run();
