import type { UserWithSites } from './directory';
import { pool, User } from '../db';

/**
 * An account that never had a Tesla login: no refresh token, no Tesla subject or Tesla email, and no
 * sites. Only confirmed-email sign-up creates these; a Tesla account whose token was cleared still has
 * one of the Tesla identifiers and is verified as before.
 */
export function isNeverTeslaAccount(user: Pick<UserWithSites, 'sites' | 'tesla_subject' | 'tesla_email'> & { has_refresh_token?: boolean }): boolean {
    return !user.has_refresh_token && !user.tesla_subject && !user.tesla_email && (user.sites ?? []).length === 0;
}

/** Account settings must stay accessible even if Tesla credentials cannot be decrypted. */
export async function getAccountDetails(userId: string) {
    const result = await pool.query<Pick<User,
        'id' | 'created_at' | 'email' | 'email_verified_at' | 'tesla_email' | 'connection_client' | 'tesla_disconnected_at'
    >>(`
        SELECT id, created_at, email, email_verified_at, tesla_email, connection_client, tesla_disconnected_at
        FROM "User" WHERE id = $1
    `, [userId]);
    return result.rows[0] ?? null;
}

export async function getConnectionClient(userId: string): Promise<string | null> {
    const result = await pool.query<{ connection_client: string }>(
        'SELECT connection_client FROM "User" WHERE id = $1', [userId]);
    return result.rows[0]?.connection_client ?? null;
}

export async function rememberMemberName(userId: string, name: string): Promise<void> {
    await pool.query(
        'UPDATE "User" SET display_name = $2 WHERE id = $1 AND display_name IS DISTINCT FROM $2',
        [userId, name],
    );
}
