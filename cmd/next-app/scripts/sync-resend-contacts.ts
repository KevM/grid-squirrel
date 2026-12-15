/**
 * Syncs confirmed account emails into the Resend segment RESEND_SEGMENT_ID.
 *
 *   npx tsx scripts/sync-resend-contacts.ts
 *
 * Needs RESEND_FULL_ACCESS_KEY, RESEND_SEGMENT_ID and DATABASE_URL. RESEND_API_KEY
 * (sending-only) is never read here: contact deletion needs a full-access key.
 *
 * Prints counts and error codes, never an address. Exits 1 when any call failed.
 */
import './bootstrap-env';
import { Resend } from 'resend';
import { pool } from '../src/lib/db';
import {
    ContactRemovalsBlocked,
    syncResendContacts,
    resendContactDeps,
} from '../src/lib/email/contact-sync';

async function listConfirmedEmails(): Promise<string[]> {
    const { rows } = await pool.query<{ email: string }>(
        `SELECT email FROM "User"
          WHERE email IS NOT NULL
            AND email_verified_at IS NOT NULL
            AND is_active = true`,
    );
    return rows.map((row) => row.email);
}

async function main(): Promise<number> {
    const key = process.env.RESEND_FULL_ACCESS_KEY?.trim();
    const segmentId = process.env.RESEND_SEGMENT_ID?.trim();
    if (!key || !segmentId) {
        console.log('::notice::Contact sync skipped. Set RESEND_FULL_ACCESS_KEY and RESEND_SEGMENT_ID to enable it.');
        return 0;
    }
    if (!process.env.DATABASE_URL?.trim()) {
        console.error('sync-resend-contacts: missing DATABASE_URL');
        return 1;
    }

    const resend = new Resend(key);
    const result = await syncResendContacts({
        listConfirmedEmails,
        ...resendContactDeps(resend, segmentId),
        onFailure: (operation, code) => console.error(`sync-resend-contacts: ${operation} failed (${code})`),
    });

    console.log(
        `added=${result.added} removed=${result.removed} kept=${result.kept} failed=${result.failed}`,
    );
    return result.failed > 0 ? 1 : 0;
}

async function closePool(): Promise<void> {
    try {
        await pool.end();
    } catch {
        // Nothing to close when the pool was never created (missing DATABASE_URL).
    }
}

async function run(): Promise<number> {
    try {
        return await main();
    } catch (error: unknown) {
        if (error instanceof ContactRemovalsBlocked) {
            console.error(`::error::${error.message} segmentSize=${error.segmentSize} plannedRemovals=${error.plannedRemovals}`);
            return 1;
        }
        const name = error instanceof Error ? error.name : 'UnknownError';
        console.error(`sync-resend-contacts failed: ${name}`);
        return 1;
    } finally {
        await closePool();
    }
}

run().then((code) => {
    process.exitCode = code;
});
