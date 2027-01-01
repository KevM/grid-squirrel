import { pool } from '../db';
import { ACCESS_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX } from './types';
import { sha256Buffer, revokeGrantAndTokens } from './grant-storage';

export async function revokeOAuthToken(token: string): Promise<void> {
    if (!token.startsWith(ACCESS_TOKEN_PREFIX) && !token.startsWith(REFRESH_TOKEN_PREFIX)) {
        return;
    }
    const tokenHash = sha256Buffer(token);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query<{ grant_id: string }>(
            `SELECT grant_id FROM "OAuthToken" WHERE token_hash = $1`,
            [tokenHash],
        );
        const row = res.rows[0];
        if (row) {
            await revokeGrantAndTokens(client, row.grant_id);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
    } finally {
        client.release();
    }
}
