import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createActivityTestDatabase, safeActivityTestSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { isSessionRevoked, revokeSession } from './session-revocation-repo';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ pool: { query } }));

describe.skipIf(!safeActivityTestSocket)('individual logout (PostgreSQL)', () => {
    let pool: Pool;

    beforeAll(async () => {
        pool = await createActivityTestDatabase('session_revocation_test');
        query.mockImplementation(pool.query.bind(pool));
        const sql = await readFile('db-migrations/20261212122939_revoke_web_session.sql', 'utf8');
        await pool.query(sql);
        await pool.query(sql);
    });

    afterAll(async () => { await pool?.end(); });

    it('retains only the signed-out session through its exact absolute expiry across DST', async () => {
        await pool.query("SET TIME ZONE 'America/Chicago'");
        const origin = Date.UTC(2090, 2, 1) / 1000;
        await revokeSession('first', origin);
        await revokeSession('first', origin);
        expect(await isSessionRevoked('first')).toBe(true);
        expect(await isSessionRevoked('second')).toBe(false);
        const result = await pool.query('SELECT id, expires_at FROM "RevokedWebSession"');
        expect(result.rows).toEqual([{
            id: expect.stringMatching(/^[a-f0-9]{64}$/),
            expires_at: new Date(Date.UTC(2090, 4, 30)), // 90 days after March 1, even across DST.
        }]);
        await pool.query('UPDATE "RevokedWebSession" SET expires_at = now()');
        expect(await isSessionRevoked('first')).toBe(false);
    });
});
